'use strict';

// settings-workspace-updates-door.test.js — D4 (docs refresh side-fix): the
// Software-updates door on Settings › Workspace.
//
// Same class of defect the D3 export/import fix already closed in this file
// (transferPanel()): `settings-save-update-token` / `settings-clear-update-token`
// (screens/settings/workspace.js's `workspaceActions`) were globally
// registered and live, but nothing in the RAIL chassis's live workspace
// section drew a door to them — the legacy body that DID draw one is
// unreachable (`stateInit.settingsView === 'rail'`), and that legacy body's
// own `load()` branch (the one that fetched `updaterStatus`) never runs
// either, for the same reason. This closes both halves so the docs
// (docs/TEAM-DEVICES-ONBOARDING.md) can honestly point a teammate at
// Settings › Workspace › Software updates.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function loadSection() { return import(rendererUrl('screens/settings/sections/workspace.js')); }
async function loadHandlers() { return import(rendererUrl('screens/settings/handlers.js')); }

test('renderWorkspaceSection: draws the Software updates door with the token field and Save/Clear', async () => {
  const { renderWorkspaceSection } = await loadSection();
  const html = renderWorkspaceSection(null, { workspace: { name: 'W', role: 'admin', artists: [] } });
  assert.match(html, /data-panel="ws-updates"/);
  assert.match(html, /id="ws-update-token-input"/);
  assert.match(html, /data-action="settings-save-update-token"/);
  assert.match(html, /data-action="settings-clear-update-token"/);
  // Never a controlled value — the token must never round-trip through render.
  assert.doesNotMatch(html, /id="ws-update-token-input"[^>]*value=/);
});

test('renderWorkspaceSection: an unread status says so honestly, never a fabricated mode', async () => {
  const { renderWorkspaceSection } = await loadSection();
  const html = renderWorkspaceSection(null, { workspace: { name: 'W', role: 'admin', artists: [] } });
  // 2026-09-25 optimize-16 w1a: the plain-words foot ("Update channel").
  assert.match(html, /Update channel: not read yet\./);
});

test('renderWorkspaceSection: a read status states the real mode and version, XSS-escaped exactly once', async () => {
  const { renderWorkspaceSection } = await loadSection();
  const html = renderWorkspaceSection(null, {
    workspace: { name: 'W', role: 'admin', artists: [] },
    updaterStatus: { mode: 'private-auto-manual', currentVersion: '1.5.0', latestVersion: '1.6.0<img src=x onerror=alert(1)>', state: 'idle' },
  });
  assert.match(html, /Private feed — token-authenticated GitHub releases/);
  assert.match(html, /v1\.5\.0/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/, 'escaped exactly once');
  assert.doesNotMatch(html, /&amp;lt;/, 'never double-escaped');
  assert.doesNotMatch(html, /<img src=x/);
});

test('these two action names are ALREADY globally registered — no new registration is owed', async () => {
  const { actions } = await loadHandlers();
  assert.equal(typeof actions['settings-save-update-token'], 'function');
  assert.equal(typeof actions['settings-clear-update-token'], 'function');
});

test('loadWorkspaceSection: fetches updaterStatus onto state when the bridge answers', async () => {
  globalThis.window = {
    api: {
      v2: { workspace: { load: async () => ({ artists: [], activeArtistId: null }) } },
      app: { updaterStatus: async () => ({ mode: 'unsigned-manual', currentVersion: '1.5.0' }) },
    },
  };
  try {
    const { loadWorkspaceSection } = await loadSection();
    const state = {};
    await loadWorkspaceSection(state);
    assert.equal(state.updaterStatus.mode, 'unsigned-manual');
  } finally {
    delete globalThis.window;
  }
});

test('loadWorkspaceSection: no updaterStatus channel on the bridge → no throw, state.updaterStatus untouched', async () => {
  globalThis.window = { api: { v2: { workspace: { load: async () => ({ artists: [], activeArtistId: null }) } } } };
  try {
    const { loadWorkspaceSection } = await loadSection();
    const state = {};
    await loadWorkspaceSection(state);
    assert.equal(state.updaterStatus, undefined);
  } finally {
    delete globalThis.window;
  }
});
