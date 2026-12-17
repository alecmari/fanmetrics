'use strict';

// W1 settings cluster fidelity test.
//
// Asserts:
//   1. workspace-name rename control renders a REAL edit affordance (not
//      needs-wiring): Rename button → workspace-rename-start; edit mode renders
//      an input + Save/Cancel; Save dispatches a settings.workspaceName patch;
//      Cancel returns to read view; name is never the brand string.
//   2. workspace-timezone renders a REAL <select> pre-set to the current
//      timezone, change dispatches a settings.workspaceTimezone patch; unset
//      workspace shows the host-local-time placeholder.
//   8. XSS: user-provided workspace name and timezone values are escaped.
//   9. workspaceActions contains all 5 new W1 actions.
//
// UNIT 8R RECONCILIATION (2026-07-24, owner pixel-reject redo — KICKOFF §5
// item 8): Settings › Export & Sync is RETIRED as a Settings mini-route (V5
// Settings is Appearance + Connections + Organization; a second export surface
// under Settings duplicated Data → Export). `screens/settings/export-sync.js`
// is deleted. Its three NON-duplicated controls
// (export-sync-set-report-format / -set-ss-format / -set-ss-range) were
// relocated VERBATIM — same action names, same canonical ids, same validation
// sets, same settings.patch({ exportDefaults }) IPC — into
// `screens/data/export/{view,handlers}.js`'s merged "Defaults" rail section.
//
// RETIRED AGAIN, FOR GOOD (S9-EXPLORE-REDESIGN.md §2.5b, U10, "RETIRE the
// doorway, REUSE the machinery"): the former groups 3-7 and 10 below rendered
// Data → Export's merged "Defaults" section and dispatched
// `screens/data/export/handlers.js`'s three export-sync-set-* actions. Both
// view.js and handlers.js are now deleted along with the 'export' route, and
// — unlike adapter.js/report-template.js — NOTHING inherited this specific
// capability: Explore › Report (screens/explore/report/**) does not render an
// exportDefaults preselect control, and nothing else calls
// `settings.patch({ exportDefaults })`. This is a genuine, if minor,
// capability loss (see the delegation prompt's item (c)): the owner can no
// longer pre-set a default report/spreadsheet format+range from the UI. It is
// not a half-orphaned wire — both the write side (these actions) and the only
// read side (handlers.js's own applyExportDefaults(), which preselected the
// now-deleted workbench's own controls) retire together, so nothing is left
// pointing at a capability that silently stopped working.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function modulePath(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

// ── Stubs ────────────────────────────────────────────────────────────────────

function installStubs({ settingsData = {}, workspaceData = {} } = {}) {
  const calls = { settingsPatch: [], settingsLoad: 0 };

  const defaultSettings = {
    autoScrapeEnabled: true,
    autoScrapeHour: 9,
    hasApifyToken: false,
    hasYoutubeApiKey: false,
    hasFacebookAccessToken: false,
    creativeAnalysisEnabled: false,
    creativeAnalysisAutoQueue: false,
  };
  const settings = { ...defaultSettings, ...settingsData };

  globalThis.window = {
    api: {
      v2: {
        personas: {
          list: async () => ({ personas: [] }),
          create: async () => ({ ok: true }),
          update: async () => ({ ok: true }),
          delete: async () => ({ ok: true }),
          assignPlatform: async () => ({ ok: true }),
        },
        dashboard: {
          load: async (accountId) => ({
            artist: { id: accountId, name: 'Test Artist', totalReach: 100, lastScrapedAt: null },
            platformCards: [],
            recentPosts: [],
            recentPostGroups: [],
          }),
        },
        discography: { load: async () => ({ summary: [], sourceMix: [], releases: [] }) },
      },
      settings: {
        load: async () => { calls.settingsLoad += 1; return { ...settings }; },
        patch: async (patch) => { calls.settingsPatch.push(patch); return { ok: true }; },
      },
      sheets: {
        loadConfig: async () => ({ spreadsheetId: null, autoSync: false }),
        autoSyncToggle: async () => ({ ok: true }),
        sync: async () => ({ results: [] }),
      },
      sessions: { list: async () => ({ sessions: [] }) },
      accounts: { deletePlatform: async () => ({ ok: true, removed: 'x', purge: {} }) },
      data: { history: async () => ({ artist: {}, platforms: [] }) },
    },
  };

  const styleStore = {};
  globalThis.document = {
    documentElement: { dataset: {}, style: { setProperty: (k, v) => { styleStore[k] = v; } } },
    // querySelector simulates .ws-rename-input with a value for save tests.
    querySelector: (sel) => {
      if (sel === '.ws-rename-input') return { value: 'New Name' };
      return null;
    },
  };
  globalThis.localStorage = {
    _m: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; },
    setItem(k, v) { this._m[k] = String(v); },
    removeItem(k) { delete this._m[k]; },
  };
  globalThis.window.localStorage = globalThis.localStorage;
  globalThis.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  // Intl stub for timezone validation in tests (avoids "Intl is not defined").
  if (typeof globalThis.Intl === 'undefined') {
    globalThis.Intl = {
      DateTimeFormat: () => ({}),
      supportedValuesOf: () => ['America/New_York', 'Europe/London', 'UTC'],
    };
  }

  return { calls, settings, workspaceData };
}

function baseState(overrides = {}) {
  return {
    activeArtistId: 'acct-1',
    artistName: 'Test Artist',
    settingsSection: 'workspace',
    personas: null,
    personaCreating: false,
    personaEditing: null,
    integrationsExpanded: null,
    workspaceRenaming: false,
    workspaceRenameError: null,
    settings: null,
    sheets: { config: null, connection: null, lastSync: null },
    settingsBusy: {},
    sessionsInventory: null,
    selectedPersonaId: null,
    personaOptions: [],
    theme: { mode: 'light', preset: 'indigo', cardStyle: 'outlined', customHue: null, customChroma: null },
    workspace: {
      name: null,      // workspace.name from the workspace read model
      timezone: null,  // workspace.timezone from the workspace read model
      artists: [{ id: 'acct-1', name: 'Test Artist', initials: 'TA', totalReach: 100, platformCount: 1, hue: 265 }],
      user: { name: 'Alec', role: 'Admin' },
      orgMode: false,
    },
    export: null,
    exportState: { mode: 'report', include: ['Audience', 'Listeners', 'Releases', 'Top posts', 'Milestones'], format: 0, ssFormat: 0, activeSheet: null },
    notice: null,
    _render() {},
    _rerenderWithLoad() {},
    ...overrides,
  };
}

// ── Module loading ─────────────────────────────────────────────────────────

let workspaceMod;

test.before(async () => {
  installStubs();
  workspaceMod = await import(modulePath('screens/settings/workspace.js'));
  // screens/data/export/view.js + handlers.js imports REMOVED (S9-EXPLORE-
  // REDESIGN.md §2.5b, U10): both are deleted along with the 'export' route.
  // See the header note for what retired with them.
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. Workspace name rename — read view + edit affordance
// ─────────────────────────────────────────────────────────────────────────────

test('workspace: read view shows current name + Rename button (not needs-wiring)', () => {
  const st = baseState();
  st.workspace.name = 'My Cool Workspace';
  const html = workspaceMod.renderSettingsWorkspace(st, { ...st });
  // Real rename affordance (not data-feature="workspace-name" needs-wiring).
  assert.match(html, /data-action="workspace-rename-start"/, 'rename-start action present');
  assert.doesNotMatch(html, /data-feature="workspace-name"/, 'no needs-wiring workspace-name feature');
  // Current name displayed.
  assert.match(html, /My Cool Workspace/);
  // Not the brand string.
  assert.ok(!/Fanmetrics/.test(html), 'name is never the brand string');
});

test('workspace: no saved name falls back to "Workspace" (not the brand)', () => {
  const st = baseState();
  st.workspace.name = null;
  const html = workspaceMod.renderSettingsWorkspace(st, { ...st });
  assert.match(html, /Workspace/);
  assert.ok(!/Fanmetrics/.test(html), 'fallback is never the brand string');
});

test('workspace: renaming=true renders the inline input + Save + Cancel (no needs-wiring)', () => {
  const st = baseState();
  st.workspace.name = 'My Cool Workspace';
  st.workspaceRenaming = true;
  const html = workspaceMod.renderSettingsWorkspace(st, { ...st });
  // Input with prefilled value.
  assert.match(html, /data-action="workspace-rename-input"/, 'rename input has data-action');
  assert.match(html, /data-action="workspace-rename-save"/, 'Save button');
  assert.match(html, /data-action="workspace-rename-cancel"/, 'Cancel button');
  // No Rename button in edit mode.
  assert.doesNotMatch(html, /data-action="workspace-rename-start"/, 'Rename button gone in edit mode');
});

test('workspace: workspace-rename-save dispatches settings.workspaceName patch', async () => {
  const { calls } = installStubs();
  const st = baseState();
  let rerendered = 0;
  st._rerenderWithLoad = () => { rerendered += 1; };
  // D-39: the rename value is now tracked in state via the input handler, and
  // save reads STATE (not a DOM querySelector). Seed the buffer the same way the
  // UI does: enter edit mode, then fire an input event with the typed value.
  workspaceMod.workspaceActions['workspace-rename-start']({}, st, 'click');
  workspaceMod.workspaceActions['workspace-rename-input']({ value: 'New Name' }, st, 'input');
  await workspaceMod.workspaceActions['workspace-rename-save']({}, st, 'click');
  assert.ok(calls.settingsPatch.some((p) => p.workspaceName === 'New Name'), 'workspaceName patched');
  assert.equal(st.workspaceRenaming, false, 'renaming mode exited after save');
  assert.ok(rerendered > 0, '_rerenderWithLoad called');
});

test('workspace: workspace-rename-cancel exits edit mode without patching', async () => {
  const { calls } = installStubs();
  const st = baseState();
  st.workspaceRenaming = true;
  let rendered = 0;
  st._render = () => { rendered += 1; };
  workspaceMod.workspaceActions['workspace-rename-cancel']({}, st, 'click');
  assert.equal(st.workspaceRenaming, false, 'renaming mode cleared');
  assert.equal(calls.settingsPatch.length, 0, 'no patch on cancel');
  assert.ok(rendered > 0, '_render called');
});

test('workspace: name is escaped in the output (XSS)', () => {
  const st = baseState();
  st.workspace.name = '<script>alert(1)</script>';
  const html = workspaceMod.renderSettingsWorkspace(st, { ...st });
  assert.doesNotMatch(html, /<script>/, 'script tag is escaped');
  assert.match(html, /&lt;script&gt;/, 'escapeHtml applied');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Workspace timezone picker
// ─────────────────────────────────────────────────────────────────────────────

test('workspace: timezone picker renders a real <select> (not needs-wiring)', () => {
  const st = baseState();
  st.workspace.timezone = null;
  const html = workspaceMod.renderSettingsWorkspace(st, { ...st });
  assert.match(html, /data-action="workspace-set-timezone"/, 'real select action');
  assert.doesNotMatch(html, /data-feature="workspace-timezone"/, 'no needs-wiring feature');
  // Host local time option is present.
  assert.match(html, /Host local time/);
});

test('workspace: timezone picker preselects the saved timezone', () => {
  const st = baseState();
  st.workspace.timezone = 'America/New_York';
  const html = workspaceMod.renderSettingsWorkspace(st, { ...st });
  // The option for America/New_York should be selected.
  assert.match(html, /America\/New_York.*selected|selected.*America\/New_York/);
});

test('workspace: workspace-set-timezone change patches settings.workspaceTimezone', async () => {
  const { calls } = installStubs();
  const st = baseState();
  let rerendered = 0;
  st._rerenderWithLoad = () => { rerendered += 1; };
  await workspaceMod.workspaceActions['workspace-set-timezone']({ value: 'Europe/London' }, st, 'change');
  assert.ok(calls.settingsPatch.some((p) => p.workspaceTimezone === 'Europe/London'), 'timezone patched');
  assert.ok(rerendered > 0, 'rerender called after save');
});

test('workspace: workspace-set-timezone with empty string clears timezone', async () => {
  const { calls } = installStubs();
  const st = baseState();
  st._rerenderWithLoad = () => {};
  await workspaceMod.workspaceActions['workspace-set-timezone']({ value: '' }, st, 'change');
  assert.ok(calls.settingsPatch.some((p) => p.workspaceTimezone === ''), 'empty tz clears to host local');
});

test('workspace: workspace-set-timezone ignores non-change events', async () => {
  const { calls } = installStubs();
  const st = baseState();
  await workspaceMod.workspaceActions['workspace-set-timezone']({ value: 'UTC' }, st, 'click');
  assert.equal(calls.settingsPatch.length, 0, 'patch not called on click');
});

// ─────────────────────────────────────────────────────────────────────────────
// 3-7. Export-sync report/spreadsheet format + range controls, and the export
// load() preselect they fed — RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10).
// See the file header note: screens/data/export/view.js + handlers.js are
// deleted along with the 'export' route, and this capability (pre-setting a
// default report/spreadsheet format+range from the UI) has no surviving host.
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// 8. XSS safety
// ─────────────────────────────────────────────────────────────────────────────

test('workspace: timezone value in select is escaped', () => {
  const st = baseState();
  // A timezone-looking string with an XSS payload.
  st.workspace.timezone = 'UTC"><script>alert(1)</script>';
  const html = workspaceMod.renderSettingsWorkspace(st, { ...st });
  assert.doesNotMatch(html, /<script>/, 'script tag escaped in tz');
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. Action map disjoint (workspace new actions don't collide with others)
// ─────────────────────────────────────────────────────────────────────────────

// The 'workspaceActions disjoint from Data → Export actions' test and the
// 'Data → Export actions contain all 3 relocated W1 export-sync actions' test
// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/handlers.js
// no longer exists, so there is no second action map left to check
// workspaceActions against, and no export-sync-* actions left to enumerate.

test('workspaceActions contains all 5 new W1 actions', () => {
  const expected = [
    'workspace-rename-start',
    'workspace-rename-cancel',
    'workspace-rename-input',
    'workspace-rename-save',
    'workspace-set-timezone',
  ];
  for (const key of expected) {
    assert.equal(typeof workspaceMod.workspaceActions[key], 'function', `workspaceActions.${key} is a function`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. Deferred controls still present (honesty check) — RETIRED (S9-EXPLORE-
// REDESIGN.md §2.5b, U10): pinned the deleted export-sync Defaults rail
// section's stub-removal + real-control posture. No surviving host renders
// this markup.
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// 11. workspace-adapter forwards name + timezone (round-trip gap fix)
//     The read model emits name/timezone; without this passthrough the rename
//     input always showed "Workspace" and the tz picker always "Host local".
// ─────────────────────────────────────────────────────────────────────────────

test('workspace-adapter forwards name + timezone from the read model VM', async () => {
  globalThis.window = {
    api: {
      v2: {
        workspace: {
          load: async () => ({
            artists: [{ id: 'a1', name: 'Elias', enabledPlatforms: [], totalReach: 0, postCount: 0, lastScrapedAt: null }],
            activeArtistId: 'a1',
            user: { name: 'You', role: 'Admin' },
            orgMode: false,
            aiEnabled: false,
            name: 'Harbor Studio',
            timezone: 'Europe/London',
          }),
        },
      },
    },
  };
  const { loadWorkspaceVM } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'workspace-adapter.js'));
  const vm = await loadWorkspaceVM();
  assert.equal(vm.name, 'Harbor Studio', 'workspace name forwarded to the VM');
  assert.equal(vm.timezone, 'Europe/London', 'workspace timezone forwarded to the VM');
});

test('workspace-adapter forwards null name/timezone when unset', async () => {
  globalThis.window = {
    api: {
      v2: {
        workspace: {
          load: async () => ({
            artists: [], activeArtistId: null,
            user: { name: 'You', role: 'Admin' }, orgMode: false, aiEnabled: false,
            name: null, timezone: null,
          }),
        },
      },
    },
  };
  const { loadWorkspaceVM } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'workspace-adapter.js'));
  const vm = await loadWorkspaceVM();
  assert.equal(vm.name, null, 'unset name forwarded as null (view falls back to "Workspace")');
  assert.equal(vm.timezone, null, 'unset timezone forwarded as null (view uses host local time)');
});

test('workspace-adapter returns an empty preview VM when preload API is absent', async () => {
  const prevWindow = globalThis.window;
  try {
    globalThis.window = {};
    const { loadWorkspaceVM } = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'workspace-adapter.js'));
    const vm = await loadWorkspaceVM();
    assert.deepEqual(vm.artists, [], 'direct browser preview has no artists');
    assert.equal(vm.activeArtistId, null, 'direct browser preview has no active artist');
    assert.equal(vm.name, null, 'direct browser preview leaves workspace name unset');
    assert.equal(vm.timezone, null, 'direct browser preview leaves timezone unset');
  } finally {
    globalThis.window = prevWindow;
  }
});

test('settings load(): section=workspace re-fetches workspace VM into state (#20)', async () => {
  const { load } = await import(modulePath('screens/settings/handlers.js'));
  globalThis.window.api.v2 = globalThis.window.api.v2 || {};
  globalThis.window.api.v2.workspace = {
    load: async () => ({
      artists: [{ id: 'acct-1', name: 'Test Artist', enabledPlatforms: [], totalReach: 100, postCount: 0, lastScrapedAt: null }],
      activeArtistId: 'acct-1', user: { name: 'Alec', role: 'Admin' }, orgMode: false, aiEnabled: false,
      name: 'Reloaded Workspace', timezone: 'America/Chicago',
    }),
  };
  const state = baseState({
    settingsSection: 'workspace',
    settings: { autoScrapeEnabled: true },
    workspace: { name: 'Old Name', timezone: 'UTC', artists: [], user: null, orgMode: false },
  });
  await load(state);
  assert.equal(state.workspace.name, 'Reloaded Workspace', 'workspace.name refreshed to freshly-loaded value');
  assert.equal(state.workspace.timezone, 'America/Chicago', 'workspace.timezone refreshed to freshly-loaded value');
});
