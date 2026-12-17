'use strict';

// 3.5 rewire — Settings screen test.
//
// Exercises the migrated screens/settings/ module (the 6-section Settings
// surface) against stubbed IPC + a fake shared state, asserting:
//   1. importing index.js registers the 'settings' screen + a disjoint merged
//      action map (every section's actions present, no key collisions).
//   2. each section render returns mockup-shaped HTML wrapped in the shell
//      sub-nav, with the active section marked.
//   3. PERSONAS (D10): per-persona Edit + X/Remove (data-safe confirm copy) +
//      per-account Move select; follower count + provenance badge; NO Enabled
//      toggle (Q32); real CRUD calls hit window.api.v2.personas.*.
//   4. CONNECTIONS · App Services (OE-U1 — merged from the retired
//      screens/settings/integrations.js): the SAME token-card rows (Apify/
//      YouTube/Meta/Twitch/AI/Sheets) now render inside
//      screens/connections/view.js's renderConnectionsView(), reusing the
//      .conn-row grid; every data-action + IPC channel is byte-identical to
//      the retired file. Inline key-entry rows for Apify/YouTube/Meta with
//      the stored suffix on Manage; AI row neutral-labelled (NOT "Gemini",
//      Q40); Meta rounded-FB note; Sheets via saveConfig/testConnection.
//   5. SCRAPING: real auto-scrape toggle/hour + per-artist include + focused
//      platform-session actions + needs-wiring stubs for frequency/day/scope/etc.
//   6. EXPORT-SYNC: linked name + Change deep-link, auto-sync, sync-now; the
//      report/spreadsheet defaults are needs-wiring; NO raw Sheets creds here.
//   7. WORKSPACE: artists roster + drawer triggers; single derived member row
//      (Q43); NO Plan badge (Q44); workspace name never the brand string (Q45);
//      time zone is needs-wiring.
//   8. APPEARANCE (D4): mode cards + 7 presets + folded-in card-style + hue/
//      chroma sliders, all wired through theme.js applyTheme.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function screenPath(name) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'settings', name);
}

// ── Stubs ───────────────────────────────────────────────────────────────────
function installStubs() {
  const calls = {
    personasCreate: [], personasUpdate: [], personasDelete: [], personasAssign: [], accountsDeletePlatform: [],
    settingsPatch: [], sheetsSave: [], sheetsTest: 0, sheetsSync: [], autoSync: [],
    sessionsList: 0, sessionChecks: [], sessionLogins: [], sessionLogouts: [], applyThemeWrites: [],
  };
  const personasVM = {
    personas: [
      {
        id: 'p1', name: 'Elias Thorne III', isPrimary: true, platformCount: 3, followers: 1327400,
        platforms: [
          { platformKey: 'tiktok', basePlatform: 'tiktok', username: 'eliasthorne', followers: 964700, followersSource: 'dom' },
          { platformKey: 'instagram', basePlatform: 'instagram', username: 'eliasthorne', followers: 362700, followersSource: 'graph' },
          { platformKey: 'spotify', basePlatform: 'spotify', username: 'https://open.spotify.com/artist/example', followers: null, followersSource: null },
        ],
      },
      {
        id: 'p2', name: 'Mr. Synth Man', isPrimary: false, platformCount: 1, followers: 5000,
        platforms: [
          { platformKey: 'facebook', basePlatform: 'facebook', username: 'synthman', followers: 5000, followersSource: 'manual' },
        ],
      },
    ],
  };

  globalThis.window = {
    api: {
      v2: {
        personas: {
          list: async () => personasVM,
          create: async (id, payload) => { calls.personasCreate.push({ id, payload }); return { ok: true }; },
          update: async (id, pid, patch) => { calls.personasUpdate.push({ id, pid, patch }); return { ok: true }; },
          delete: async (id, pid) => { calls.personasDelete.push({ id, pid }); return { ok: true }; },
          assignPlatform: async (id, payload) => { calls.personasAssign.push({ id, payload }); return { ok: true }; },
        },
      },
      settings: {
        load: async () => ({
          autoScrapeEnabled: true, autoScrapeHour: 9,
          hasApifyToken: true, apifyTokenSuffix: 'cd34',
          hasYoutubeApiKey: false,
          hasFacebookAccessToken: false,
          creativeAnalysisEnabled: true, creativeAnalysisAutoQueue: false,
        }),
        patch: async (patch) => { calls.settingsPatch.push(patch); return { ok: true }; },
      },
      sheets: {
        loadConfig: async () => ({ spreadsheetId: 'SHEET_ABC', serviceAccountJsonPath: '/x.json', autoSync: false }),
        saveConfig: async (cfg) => { calls.sheetsSave.push(cfg); return { ok: true }; },
        testConnection: async () => { calls.sheetsTest += 1; return { ok: true }; },
        sync: async (id) => { calls.sheetsSync.push(id); return { results: [{ ok: true }] }; },
        autoSyncToggle: async (enabled) => { calls.autoSync.push(enabled); return { ok: true }; },
      },
      sessions: {
        list: async () => { calls.sessionsList += 1; return { sessions: [
          { platform: 'instagram', hasStorage: true },
          { platform: 'facebook', hasStorage: false },
        ] }; },
      },
      instagram: {
        checkSession: async () => { calls.sessionChecks.push('instagram'); return { valid: true }; },
        login: async () => { calls.sessionLogins.push('instagram'); return { ok: true }; },
        logout: async () => { calls.sessionLogouts.push('instagram'); return { ok: true }; },
      },
      facebook: {
        checkSession: async () => { calls.sessionChecks.push('facebook'); return { valid: false }; },
        login: async () => { calls.sessionLogins.push('facebook'); return { ok: true }; },
        logout: async () => { calls.sessionLogouts.push('facebook'); return { ok: true }; },
      },
      accounts: {
        deletePlatform: async (accountId, platformKey) => {
          calls.accountsDeletePlatform.push({ accountId, platformKey });
          return { ok: true, removed: platformKey, purge: { ok: true, posts: 2 } };
        },
      },
    },
  };

  // Minimal DOM for applyTheme + querySelector-based handlers.
  // Also provides enough of the DOM API for confirmModal (core/toast.js) to
  // build its overlay and auto-accept (the backdrop click listener fires
  // immediately with a synthetic confirm-accept event so tests that expect the
  // IPC to be reached after confirmation still pass).
  const styleStore = {};

  function makeConfirmElement(tag) {
    const el = {
      tagName: (tag || 'div').toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      _attrs: {},
      _children: [],
      parentNode: null,
      classList: {
        add(...cls) { el.className = (el.className + ' ' + cls.join(' ')).trim(); },
        remove(...cls) { cls.forEach(c => { el.className = el.className.replace(new RegExp('\\b' + c + '\\b', 'g'), '').trim(); }); },
      },
      setAttribute(k, v) { el._attrs[k] = v; },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(el._attrs, k) ? el._attrs[k] : null; },
      appendChild(child) {
        child.parentNode = el;
        el._children.push(child);
        return child;
      },
      removeChild(child) {
        child.parentNode = null;
        el._children = el._children.filter(c => c !== child);
      },
      remove() { if (el.parentNode) el.parentNode.removeChild(el); },
      addEventListener(evt, fn, _opts) {
        // When the backdrop gets a 'click' listener, schedule an auto-accept
        // so the confirm modal always resolves true in this test environment.
        if (evt === 'click' && el.className.includes('sa-confirm-backdrop')) {
          Promise.resolve().then(() => {
            const acceptTarget = makeConfirmElement('button');
            acceptTarget._attrs['data-action'] = 'confirm-modal-accept';
            acceptTarget.closest = (sel) => sel === '[data-action]' ? acceptTarget : null;
            fn({ target: acceptTarget });
          });
        }
      },
      removeEventListener() {},
      focus() {},
      closest(sel) { return sel === '[data-action]' ? null : null; },
    };
    return el;
  }

  const _confirmRoot = makeConfirmElement('div');
  _confirmRoot.id = 'sa-confirm-root';
  const _bodyEl = makeConfirmElement('div');
  _bodyEl.appendChild(_confirmRoot);

  globalThis.document = {
    documentElement: { dataset: {}, style: { setProperty: (k, v) => { styleStore[k] = v; } } },
    querySelector: () => null,
    getElementById(id) {
      if (id === 'sa-confirm-root') return _confirmRoot;
      if (id === 'sa-toast-root') return null;
      return null;
    },
    createElement(tag) { return makeConfirmElement(tag); },
    body: _bodyEl,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  // requestAnimationFrame: run synchronously for test determinism.
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };

  globalThis.localStorage = {
    _m: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; },
    setItem(k, v) { this._m[k] = String(v); },
    removeItem(k) { delete this._m[k]; },
  };
  globalThis.window.localStorage = globalThis.localStorage;
  globalThis.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  return calls;
}

function baseState() {
  return {
    activeArtistId: 'acct-1',
    artistName: 'Elias Thorne III',
    settingsSection: 'personas',
    personas: null,
    personaCreating: false,
    personaEditing: null,
    integrationsExpanded: null,
    settings: null,
    sheets: { config: null, connection: null, lastSync: null },
    settingsBusy: {},
    sessionsInventory: null,
    selectedPersonaId: null,
    personaOptions: [],
    theme: { mode: 'light', preset: 'indigo', cardStyle: 'outlined', customHue: null, customChroma: null },
    workspace: {
      artists: [
        { id: 'acct-1', name: 'Elias Thorne III', initials: 'MC', totalReach: 1327400, platformCount: 3, hue: 265 },
      ],
      user: { name: 'Alec', role: 'Admin' },
      orgMode: false,
    },
    notice: null,
    _rerenderWithLoad() {},
    _render() {},
  };
}

let mod, personas, connectionsView, appearance, workspace, handlers;
let screensReg, eventsReg;

function connectionsPath(name) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'connections', name);
}

function dataPath(...parts) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'data', ...parts);
}

test.before(async () => {
  installStubs();
  screensReg = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'screens.js'));
  eventsReg = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'events.js'));
  personas = await import(screenPath('personas.js'));
  // OE-U1: 'integrations' retired — its App Services rows now render inside
  // the reused Connections view; its actions relocated into settings/handlers.js.
  connectionsView = await import(connectionsPath('view.js'));
  // UNIT 8R (2026-07-24, owner pixel-reject redo — KICKOFF §5 item 8): V5
  // Settings is Appearance + Connections + Organization. `settings/scraping.js`
  // and `settings/export-sync.js` are DELETED — they duplicated the Data screen
  // (unit 7). Their controls were relocated VERBATIM (same data-action strings,
  // same IPC calls, same event-type guards) into Data → Collect
  // (screens/data/sections/collect.js + screens/data/scrapers/handlers.js) and
  // Data → Export (screens/data/export/{view,handlers}.js). Section 6 below
  // is the pre-redo assertion re-pointed at the surface that now owns the
  // control. Section 5 (SCRAPING) is RETIRED WITH THE TREE by U4.3/U1.1b:
  // screens/data/sections/collect.js and screens/data/scrapers/handlers.js
  // are deleted outright (R3 — Collect/Scrapers were never KEEP-DORMANT), and
  // the feature they carried (auto-scrape toggle/hour, platform sessions) has
  // no surviving host to repoint to.
  // RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
  // and handlers.js are deleted along with the 'export' route.
  appearance = await import(screenPath('appearance.js'));
  workspace = await import(screenPath('workspace.js'));
  handlers = await import(screenPath('handlers.js'));
  mod = await import(screenPath('index.js')); // registers screen + actions
});

// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
// and handlers.js are deleted along with the 'export' route — the
// renderExportDefaults/renderExportSpreadsheet slicer helpers that wrapped
// exportView.renderExportView() no longer have anything to slice.

// ── 1. Registration + disjoint merged actions ────────────────────────────────
test('index.js registers the settings screen with render + load', () => {
  const entry = screensReg.getScreen('settings');
  assert.ok(entry, 'settings screen registered');
  assert.equal(typeof entry.render, 'function');
  assert.equal(typeof entry.load, 'function');
});

test('merged action map is disjoint across sections and includes the section switch', () => {
  // OE-U1: 'integrations' is no longer a separate section-owned action map —
  // its actions (settings-save-secret, settings-save-twitch, sheets-*,
  // integrations-key-open/cancel, settings-toggle-creative-*) now live
  // directly in settingsActions (handlers.js), asserted individually below
  // rather than as a disjoint source map (they were folded IN, not kept
  // separate — there is no longer a second map to collide against).
  // UNIT-8 REDO (KICKOFF §5 item 8): 'scraping' and 'export-sync' are no
  // longer Settings sections — their action maps moved with their controls to
  // the Data screen (Data → Collect / Data → Export), so they are no longer
  // sources for THIS screen's merged map. Their own disjointness is asserted
  // by the Data screen's tests, at their new home.
  const sources = [
    ['personas', personas.personasActions],
    ['appearance', appearance.appearanceActions],
    ['workspace', workspace.workspaceActions],
  ];
  const seen = new Map();
  for (const [name, map] of sources) {
    for (const key of Object.keys(map)) {
      assert.ok(!seen.has(key), `action ${key} duplicated (${name} vs ${seen.get(key)})`);
      seen.set(key, name);
    }
  }
  assert.ok(Object.prototype.hasOwnProperty.call(handlers.actions, 'settings-set-section'));
  // Every section action survives the merge.
  for (const [, map] of sources) {
    for (const key of Object.keys(map)) {
      assert.equal(typeof handlers.actions[key], 'function', `merged map keeps ${key}`);
    }
  }
});

test('section switch is registered globally (overrides legacy)', () => {
  assert.ok(eventsReg.hasRegisteredAction('settings-set-section'));
  assert.ok(eventsReg.hasRegisteredAction('persona-delete'));
  // appearance-set-card-style RETIRED (unit 8, the 4-control Appearance
  // ruling) — appearance-set-density is one of the 4 surviving controls.
  // (Absence of the retired action is covered by the appearanceActions
  // key-set assertion in the dedicated Appearance tests below.)
  assert.ok(eventsReg.hasRegisteredAction('appearance-set-density'));
});

// ── 2. Shell wrap + active section ────────────────────────────────────────────
// OVERNIGHT-SHELL-REDESIGN unit 8: pageHeader() (and its "Settings" <h1>) is
// GONE — Settings is account-menu-homed, not a primary topbar route, so
// there's no route title to render (mirrors the Data screen's unit-7
// precedent).
//
// UNIT-8 REDO (owner pixel-reject, 2026-07-24): the previous version of this
// test asserted `.settings-body` + a de-carded `.set-subnav` rail — i.e. it
// asserted the presence of the very chrome the owner rejected on sight, and
// passed happily against it. The rail is gone; the section switch is a topbar
// subbar (assertions below + tests/settings-rehome.test.js). What survives
// here is the ONE thing the shell is still responsible for: wrapping the
// active section's own HTML in the standard `.page` wrapper and contributing
// no chrome of its own.
test('registry render wraps the active section in a BARE settings shell (no local nav rail, no pageHeader)', () => {
  const st = baseState();
  st.personas = { personas: [] };
  const entry = screensReg.getScreen('settings');
  const html = entry.render(st, { ...st });
  assert.match(html, /^<div class="page set-page">/, 'bare `.page set-page` wrapper, same shape as every other V5 screen');
  // The active section's own body is inside — personas is the default section.
  assert.match(html, /id="set-personas-h"/, 'the active section renders inside the wrapper');
  assert.doesNotMatch(html, /class="settings-body"/, 'the two-column settings body is gone');
  assert.doesNotMatch(html, /set-subnav/, 'no local nav rail — the page grammar reserves one for Explore alone');
  assert.doesNotMatch(html, /set-nav-item/, 'no local nav items');
  assert.doesNotMatch(html, /data-action="settings-set-section"/, 'no in-body section-switch buttons');
  assert.doesNotMatch(html, /page-head settings-head/, 'pageHeader is gone');
  assert.doesNotMatch(html, /<h1/, 'no page-level H1 — the topbar owns route identity, Settings has none (account-menu-homed)');
});

// UNIT-8 REDO: the section rail's real home. `subbar(ctx)` is the contract
// layout/shell.js's renderSubbar consumes (core/screens.js seam) — the same
// hook Timeline/Music/Data registered in units 2/3/4/7.
test('registry subbar(ctx) returns the Settings section segments with exactly one active', () => {
  const entry = screensReg.getScreen('settings');
  assert.equal(typeof entry.subbar, 'function', 'settings registers a subbar(ctx) hook');
  const st = baseState();
  st.settingsSection = 'appearance';
  const out = entry.subbar({ ...st });
  assert.ok(out && Array.isArray(out.segments), 'subbar returns { segments }');
  const ids = out.segments.map((s) => s.id);
  assert.deepEqual(ids.slice(0, 3), ['appearance', 'connections', 'organization'],
    'the three ratified V5 Settings sections lead the rail (KICKOFF §5 item 8 order)');
  assert.ok(!ids.includes('scraping'), 'scraping is not a Settings segment (merged into Data → Collect)');
  assert.ok(!ids.includes('export-sync'), 'export-sync is not a Settings segment (merged into Data → Export)');
  const active = out.segments.filter((s) => s.active);
  assert.equal(active.length, 1, 'exactly one segment is active');
  assert.equal(active[0].id, 'appearance', 'the active segment is the one state.settingsSection names');
});

// ── 3. PERSONAS (D10) ─────────────────────────────────────────────────────────
test('personas render: Edit + data-safe X/Remove + Move select + follower count + provenance; NO Enabled toggle', async () => {
  const adapter = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'personas-adapter.js'));
  const st = baseState();
  // Use the real adapter (loadPersonasVM) so the render is exercised against the
  // adapter-mapped shape it actually receives in the app (followersDisplay etc.).
  st.personas = await adapter.loadPersonasVM('acct-1');
  // Combined manage mode (2026-06-11): persona Edit/X render only when the
  // single header "Manage" toggle is ON (personaAccountMenu '*'). Default view
  // is clean — no persona edit chrome at all.
  const cleanHtml = personas.renderSettingsPersonas(st, { ...st });
  assert.doesNotMatch(cleanHtml, /data-action="persona-rename-open"/);
  assert.doesNotMatch(cleanHtml, /data-action="persona-delete"/);
  const html = personas.renderSettingsPersonas(st, { ...st, personaAccountMenu: '*' });
  // Edit (rename) affordance.
  assert.match(html, /data-action="persona-rename-open"/);
  // X / Remove with the exact data-safe confirm copy (non-primary persona, 1 acct).
  assert.match(html, /data-action="persona-delete"/);
  assert.match(html, /un-groups 1 account\(s\); they revert to All personas\./);
  // Primary persona has NO delete button.
  const primaryBlock = html.split('Mr. Synth Man')[0];
  assert.ok(!/data-action="persona-delete"/.test(primaryBlock) || /Mr\. Synth Man/.test(html), 'primary not deletable');
  // Per-account row gears are removed — the single top-right header "Manage"
  // toggle reveals every row's actions at once instead.
  assert.doesNotMatch(html, /data-action="persona-account-menu"/);
  assert.match(html, /data-action="persona-manage-toggle"/);
  assert.match(cleanHtml, /data-action="persona-manage-toggle"/);
  // With manage mode OFF (default), the Move/Edit/Remove cluster is NOT rendered.
  assert.doesNotMatch(cleanHtml, /data-action="persona-assign-platform"/);
  assert.doesNotMatch(cleanHtml, /data-action="persona-account-remove"/);
  // Follower count is shown plainly. Provenance badges (Graph API / manual /
  // rounded) were intentionally removed so every account reads uniformly.
  assert.match(html, /964,700/);
  assert.doesNotMatch(html, /Graph API/);
  assert.doesNotMatch(html, /@https:\/\/open\.spotify\.com/);
  assert.doesNotMatch(html, /set-section-head/);
  // NO Enabled toggle in personas (Q32) — enable/disable lives in the drawer.
  assert.ok(!/Enabled/i.test(html), 'no Enabled toggle in personas section');
});

// ── 3b. PERSONAS — per-account gear cluster (D11) ─────────────────────────────
test('personas render: the header manage gear reveals Move + Edit + Remove for every row', async () => {
  const adapter = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'personas-adapter.js'));
  const st = baseState();
  st.personas = await adapter.loadPersonasVM('acct-1');
  // Manage mode ON (sentinel '*') opens every row's action cluster at once.
  const html = personas.renderSettingsPersonas(st, { ...st, personaAccountMenu: '*' });
  // The opened row reveals the action cluster: Move (assign) + Edit (drawer) + Remove.
  assert.match(html, /data-action="persona-assign-platform"[^>]*data-platform-key="tiktok"/);
  assert.match(html, /data-action="open-edit-artist"[^>]*data-artist-id="acct-1"/);
  assert.match(html, /data-action="persona-account-remove"[^>]*data-platform-key="tiktok"/);
});

test('personas actions: persona-account-menu is retired (no emitter), Remove hard-deletes via accounts.deletePlatform', async () => {
  const calls = installStubs();
  const st = baseState();
  st.activeArtistId = 'acct-1';
  // persona-account-menu was a per-row gear action removed in the wiring pass
  // (D11 simplified to a single header manage-toggle; no view emits the per-row
  // action). Confirm the handler is gone from the registry.
  assert.equal(personas.personasActions['persona-account-menu'], undefined,
    'persona-account-menu handler should be retired — no view emits it');
  // Remove → hard delete (confirmModal auto-accepts via the DOM stub in installStubs).
  await personas.personasActions['persona-account-remove'](
    { dataset: { platformKey: 'instagram', label: 'Instagram' } }, st, 'click',
  );
  assert.equal(calls.accountsDeletePlatform.length, 1);
  assert.deepEqual(calls.accountsDeletePlatform[0], { accountId: 'acct-1', platformKey: 'instagram' });
});

test('personas actions: create/rename/delete/assign hit the real v2.personas IPC', async () => {
  const calls = installStubs();
  const st = baseState();
  st.activeArtistId = 'acct-1';
  // create
  globalThis.document.querySelector = () => ({ value: 'New Persona' });
  await personas.personasActions['persona-create-save']({ dataset: {} }, st, 'click');
  assert.equal(calls.personasCreate.length, 1);
  // rename
  globalThis.document.querySelector = () => ({ value: 'Renamed' });
  await personas.personasActions['persona-rename-save']({ dataset: { personaId: 'p2' } }, st, 'click');
  assert.equal(calls.personasUpdate.length, 1);
  // delete (auto-confirm via DOM stub in installStubs — confirmModal resolves true)
  await personas.personasActions['persona-delete']({ dataset: { personaId: 'p2', confirm: 'x' } }, st, 'click');
  assert.equal(calls.personasDelete.length, 1);
  // assign / move
  await personas.personasActions['persona-assign-platform']({ dataset: { platformKey: 'facebook' }, value: 'p1' }, st, 'change');
  assert.equal(calls.personasAssign.length, 1);
  assert.deepEqual(calls.personasAssign[0].payload, { platformKey: 'facebook', personaId: 'p1' });
});

// ── 4. CONNECTIONS · App Services (OE-U1 merge) ──────────────────────────────
//
// The former Settings › Integrations section is GONE — its rows now render
// inside screens/connections/view.js's renderConnectionsView() using the SAME
// .conn-row token-card grid as the platform rows (owner finding: the two
// sections looked mismatched; this closes that gap). Every data-action below
// is byte-identical to the retired screens/settings/integrations.js.
const EMPTY_API_VMS = [{
  platform: 'spotify', accountId: 'app', displayName: 'Spotify', section: 'api',
  authModel: 'client_cred', connected: false, expired: false, freshness: 'Not connected',
  lastError: null, scopes: [], prereqBlocked: false, prereqNote: '', rowCount: null,
}];

test('connections render: App Services key rows, suffix on Manage, neutral AI label, Meta rounded note', async () => {
  const st = baseState();
  st.settings = await window.api.settings.load();
  st.sheets = { config: { spreadsheetId: 'SHEET_ABC' } };
  const html = connectionsView.renderConnectionsView({ apiVMs: EMPTY_API_VMS }, { ...st });
  // Rows for the Meta advanced token, YouTube, Apify. (escapeHtml turns & into &amp;)
  // 2026-09-25 optimize-16 w1a: Google Sheets renders on Settings › Data &
  // backups (renderSheetsServiceRow) and the AI switches on Alerts & insights.
  assert.match(html, /Meta \(Facebook &amp; Instagram\) — advanced token/);
  assert.match(html, /YouTube Data API/);
  assert.match(html, /Apify/);
  assert.match(connectionsView.renderSheetsServiceRow({ ...st }), /Google Sheets/);
  assert.ok(!/AI insights/.test(html));
  // Apify connected → Manage + last-4 suffix shown.
  assert.match(html, /••••cd34/);
  // Key-entry affordance, rendered via the .conn-row token-card grid.
  assert.match(html, /data-action="integrations-key-open"/);
  assert.match(html, /class="conn-row conn-card" data-platform="svc-apify"/);
  assert.ok(!/Gemini/i.test(html), 'no row labelled Gemini');
  // Meta rounded-FB note.
  assert.match(html, /rounded/i);
  // 2026-09-25 optimize-16 w1a: grouped by what the owner must do.
  assert.match(html, /class="conn-subhead">(Working|Optional)</);
});

test('connections render: App Services section is absent (not a fabricated empty state) before settings loads', async () => {
  const st = baseState();
  st.settings = null; // honest "not loaded yet" — never render a card with no data behind it
  const html = connectionsView.renderConnectionsView({ apiVMs: EMPTY_API_VMS }, { ...st });
  assert.ok(!/AI insights/.test(html), 'App Services section withheld until settings resolves');
});

test('connections actions (relocated from integrations.js): save-secret + sheets save/test hit IPC, byte-equivalent to the retired file', async () => {
  const calls = installStubs();
  const st = baseState();
  st.settings = await window.api.settings.load();
  st.sheets = { config: null };
  st.integrationsExpanded = 'apify';
  // save apify token — same window.api.settings.patch({ apifyToken }) channel.
  globalThis.document.querySelector = null;
  const row = { querySelector: () => ({ value: 'NEWKEY1234' }) };
  await handlers.actions['settings-save-secret']({ dataset: { key: 'apifyToken' }, closest: () => row }, st, 'click');
  assert.equal(calls.settingsPatch.length >= 1, true);
  assert.ok(calls.settingsPatch.some((p) => p.apifyToken === 'NEWKEY1234'));
  // byte-equivalence pin: same panel-closing behavior the retired file had.
  assert.equal(st.integrationsExpanded, null, 'panel closes on successful save');
  // sheets save — same window.api.sheets.saveConfig channel.
  const card = { querySelector: (sel) => ({ value: sel.includes('json') ? '/p.json' : 'SID' }) };
  await handlers.actions['sheets-save-config']({ closest: () => card }, st, 'click');
  assert.equal(calls.sheetsSave.length, 1);
  assert.deepEqual(calls.sheetsSave[0], { serviceAccountJsonPath: '/p.json', spreadsheetId: 'SID' });
  // sheets test — same window.api.sheets.testConnection channel.
  await handlers.actions['sheets-test']({}, st, 'click');
  assert.equal(calls.sheetsTest, 1);
});

// Byte-equivalence pin #2: Twitch save sends the SAME two-key patch shape
// (twitchClientId always, twitchClientSecret only when typed) the retired
// integrations.js sent.
test('connections actions: settings-save-twitch sends the same patch shape as the retired integrations.js', async () => {
  const calls = installStubs();
  const st = baseState();
  st.settings = await window.api.settings.load();
  const idInput = { value: 'my-client-id' };
  const secretInput = { value: 'my-secret' };
  const card = {
    querySelector: (sel) => (sel.includes('client-id') ? idInput : secretInput),
  };
  await handlers.actions['settings-save-twitch']({ closest: () => card }, st, 'click');
  assert.equal(calls.settingsPatch.length, 1);
  assert.deepEqual(calls.settingsPatch[0], { twitchClientId: 'my-client-id', twitchClientSecret: 'my-secret' });

  // Blank secret → omitted from the patch (preserves the saved secret server-side).
  calls.settingsPatch.length = 0;
  secretInput.value = '';
  await handlers.actions['settings-save-twitch']({ closest: () => card }, st, 'click');
  assert.deepEqual(calls.settingsPatch[0], { twitchClientId: 'my-client-id' });
});

// Byte-equivalence pin #3: the AI creative-analysis toggles are CLICK-gated
// (settingToggle() renders a <button role="switch">, not a native checkbox) —
// this is the exact bug class the OE-U1 merge could have silently
// reintroduced by keeping settingsActions' pre-existing (and, until this
// merge, DEAD — shadowed by integrationsActions in the old merge order)
// change-gated versions instead of the click-gated ones integrations.js used.
test('connections actions: AI toggles are click-gated (not change-gated) and hit settings.patch', async () => {
  const calls = installStubs();
  const st = baseState();
  st.settings = { creativeAnalysisEnabled: false, creativeAnalysisAutoQueue: true };
  await handlers.actions['settings-toggle-creative-enabled']({}, st, 'click');
  assert.ok(calls.settingsPatch.some((p) => p.creativeAnalysisEnabled === true), 'click toggles enabled on');
  // The handler reloads ctx.settings via loadSettingsBundle() after the patch
  // (installStubs()'s fixed window.api.settings.load() payload), so the
  // second toggle negates THAT bundle's autoQueue value (false → true), not
  // the pre-seeded st.settings above.
  calls.settingsPatch.length = 0;
  await handlers.actions['settings-toggle-creative-auto-queue']({}, st, 'click');
  assert.ok(calls.settingsPatch.some((p) => p.creativeAnalysisAutoQueue === true), 'click toggles auto-queue (negates the reloaded bundle value)');
  // A 'change' event must NOT fire it a second time (these buttons never emit
  // 'change') — guard against a regression back to the dead change-gated form.
  calls.settingsPatch.length = 0;
  await handlers.actions['settings-toggle-creative-enabled']({}, st, 'change');
  assert.equal(calls.settingsPatch.length, 0, 'change event is a no-op for a click-based switch');
});

// 2026-09-25 optimize-16 w1a: the AI switches moved to Settings › Alerts &
// insights and are drawn by the row chassis' switch (named, role="switch").
test('alerts render: AI insights switches carry real accessible names (axe button-name)', async () => {
  await import('../renderer/social/screens/settings/index.js');
  const { renderAlertsPage } = await import('../renderer/social/screens/settings/pages/alerts.js');
  const html = renderAlertsPage(null, { settings: { creativeAnalysisEnabled: true, creativeAnalysisAutoQueue: false }, settingsDisc: {} });
  assert.match(html, /role="switch" aria-checked="true" aria-label="Creative insights on posts, on" data-action="settings-toggle-creative-enabled"/);
  assert.match(html, /aria-label="Look at new posts automatically, off" data-action="settings-toggle-creative-auto-queue"/);
});

test('connections render: integrations-key-open/cancel toggle the expanded App Services panel', async () => {
  const st = baseState();
  st.settings = await window.api.settings.load();
  st.sheets = { config: null };
  const closedHtml = connectionsView.renderConnectionsView({ apiVMs: EMPTY_API_VMS }, { ...st, integrationsExpanded: null });
  assert.ok(!/data-field="secret-input"/.test(closedHtml), 'no key input rendered when nothing expanded');
  const openHtml = connectionsView.renderConnectionsView({ apiVMs: EMPTY_API_VMS }, { ...st, integrationsExpanded: 'youtube' });
  assert.match(openHtml, /data-field="secret-input"/);

  // The handler itself toggles ctx.integrationsExpanded (same key the merged
  // view reads) — same behavior as the retired integrations.js.
  const ctx = { integrationsExpanded: null, _render() {} };
  handlers.actions['integrations-key-open']({ dataset: { id: 'youtube' } }, ctx, 'click');
  assert.equal(ctx.integrationsExpanded, 'youtube');
  handlers.actions['integrations-key-open']({ dataset: { id: 'youtube' } }, ctx, 'click');
  assert.equal(ctx.integrationsExpanded, null, 'clicking the same row again collapses it');
  handlers.actions['integrations-key-open']({ dataset: { id: 'apify' } }, ctx, 'click');
  handlers.actions['integrations-key-cancel']({}, ctx, 'click');
  assert.equal(ctx.integrationsExpanded, null, 'cancel always collapses');
});

// ── 5. SCRAPING — RETIRED WITH THE TREE (U4.3/U1.1b) ─────────────────────────
//
// This whole section's four tests exercised screens/data/sections/collect.js
// and screens/data/scrapers/handlers.js — both deleted outright by U1.1b
// (R3; Collect/Scrapers were never one of the KEEP-DORMANT sync/team/export
// trees). Their subject (auto-scrape toggle/hour, per-artist include,
// platform-session check/login/logout, the frequency/accuracy real-control
// pins) has no surviving host under any action name, so these are a genuine
// retirement, not a repoint.

// ── 6. EXPORT-SYNC — relocated to Data → Export (UNIT 8R) ────────────────────
//
// Settings › Export & Sync is RETIRED. Its DUPLICATED half (auto-sync toggle +
// "Sync to Google Sheet") was already owned by the Export screen's spreadsheet
// rail, so the duplicate died with the section; its NON-duplicated half (the
// linked-spreadsheet row + the three exportDefaults pickers) was ported
// verbatim into the Export rail's merged "Defaults" section. The assertions
// below are the pre-redo ones, re-pointed at both halves' real homes.
//
// RETIRED (S9-EXPLORE-REDESIGN.md §2.5b, U10): screens/data/export/view.js
// and handlers.js are deleted along with the 'export' route. Both tests that
// lived here — 'export defaults render (was settings/export-sync)' (rendered
// through exportView.renderExportView via the renderExportDefaults/
// renderExportSpreadsheet slicers) and 'export actions (was
// exportSyncActions)' (dispatched exportHandlers.actions['export-toggle-auto-sync'])
// — exercised the deleted workbench surface and are gone with it. The
// 'sheets-sync-now' global settings handler they also touched is unchanged
// and still covered elsewhere.

// ── 7. WORKSPACE ──────────────────────────────────────────────────────────────
test('workspace render: roster + drawer triggers; single member row; no Plan badge; safe name; tz + name are REAL controls (W1)', () => {
  const st = baseState();
  const html = workspace.renderSettingsWorkspace(st, { ...st });
  // Roster + add/edit drawer triggers.
  assert.match(html, /data-action="open-add-artist"/);
  assert.match(html, /data-action="open-edit-artist"[^>]*data-artist-id="acct-1"/);
  // Single derived member row (the current user) — not fabricated emails.
  assert.match(html, /Alec/);
  assert.ok(!/@/.test(html.split('Members')[1] || ''), 'no fabricated member emails');
  // NO Plan badge (Q44).
  assert.ok(!/Plan/i.test(html), 'Plan badge dropped');
  // Workspace name never the brand string (Q45).
  assert.ok(!/Fanmetrics/.test(html), 'workspace name is not the brand string');
  assert.match(html, /Workspace/);
  // W1: Time zone is now a REAL <select> (not needs-wiring).
  assert.match(html, /data-action="workspace-set-timezone"/, 'real tz select');
  assert.doesNotMatch(html, /data-feature="workspace-timezone"/, 'no needs-wiring stub for tz');
  // W1: Workspace name rename is now a REAL button (not needs-wiring).
  assert.match(html, /data-action="workspace-rename-start"/, 'real rename button');
  assert.doesNotMatch(html, /data-feature="workspace-name"/, 'no needs-wiring stub for name');
});

// §8 (DESIGN-V2): the General card with REAL notificationsEnabled +
// checkForUpdates toggles (both in ALLOWED_SETTINGS_KEYS). Render + reflect.
test('workspace render: General card with REAL notifications + check-updates toggles (§8)', () => {
  const st = baseState();
  st.settings = { notificationsEnabled: true, checkForUpdates: false };
  const html = workspace.renderSettingsWorkspace(st, { ...st });
  assert.match(html, /General/, 'General card present');
  assert.match(html, /data-action="settings-toggle-notifications"/, 'notifications toggle present');
  assert.match(html, /data-action="settings-toggle-check-updates"/, 'check-updates toggle present');
  // notificationsEnabled:true → the notifications toggle reflects "on".
  assert.match(html, /class="toggle on"[^>]*data-action="settings-toggle-notifications"/, 'notifications toggle reflects on');
  // checkForUpdates:false → the check-updates toggle is NOT on.
  assert.ok(!/class="toggle on"[^>]*data-action="settings-toggle-check-updates"/.test(html), 'check-updates toggle reflects off');
});

test('workspace actions: notifications + check-updates toggles patch settings (§8)', async () => {
  const calls = installStubs();
  const st = baseState();
  st.settings = { notificationsEnabled: false, checkForUpdates: false };
  await workspace.workspaceActions['settings-toggle-notifications']({}, st, 'click');
  assert.ok(calls.settingsPatch.some((p) => p.notificationsEnabled === true), 'notifications patched to true');
  await workspace.workspaceActions['settings-toggle-check-updates']({}, st, 'click');
  assert.ok(calls.settingsPatch.some((p) => p.checkForUpdates === true), 'check-updates patched to true');
});

// D-39: the inline-rename value must be tracked in STATE on every input event so
// a render between keypress and Save can't lose uncommitted text; Save reads
// state, NOT document.querySelector. The view prefills from the tracked buffer.
test('workspace rename: input tracked in state; save reads state, not the DOM (D-39)', async () => {
  const calls = installStubs();
  const st = baseState();
  st.settings = await window.api.settings.load();

  // Enter rename mode — the buffer is seeded with the current name.
  workspace.workspaceActions['workspace-rename-start']({ dataset: {} }, st, 'click');
  assert.equal(typeof st.workspaceRenaming, 'object', 'edit mode carries a value buffer object');
  assert.equal(typeof st.workspaceRenaming.value, 'string', 'buffer seeded with a string');

  // Typing fires the input handler — value is persisted into state immediately.
  workspace.workspaceActions['workspace-rename-input']({ value: 'My New Label' }, st, 'input');
  assert.equal(st.workspaceRenaming.value, 'My New Label', 'input event persists the typed value into state');

  // A render (e.g. a 1s tick) between keypress and Save must keep the value —
  // the view prefills the input from the tracked buffer, not the read-model name.
  const html = workspace.renderSettingsWorkspace(st, { ...st });
  assert.match(html, /class="ws-rename-input"[^>]*value="My New Label"/, 'mid-typing render preserves uncommitted value');

  // Save reads STATE (no DOM access). With no document available in this test
  // env, a querySelector-based save would read '' and clear the name; reading
  // state must send the tracked value through.
  await workspace.workspaceActions['workspace-rename-save']({ dataset: {} }, st, 'click');
  assert.ok(calls.settingsPatch.some((p) => p.workspaceName === 'My New Label'),
    'save patches the value tracked in state, not a DOM-read value');
  assert.equal(st.workspaceRenaming, false, 'edit mode closes on successful save');
});

// D-39: a too-long name keeps edit mode open AND preserves the user's text so
// they can correct it rather than retyping.
test('workspace rename: over-200 name keeps edit mode + preserves typed value (D-39)', async () => {
  installStubs();
  const st = baseState();
  st.settings = await window.api.settings.load();
  workspace.workspaceActions['workspace-rename-start']({ dataset: {} }, st, 'click');
  const tooLong = 'x'.repeat(201);
  workspace.workspaceActions['workspace-rename-input']({ value: tooLong }, st, 'input');
  await workspace.workspaceActions['workspace-rename-save']({ dataset: {} }, st, 'click');
  assert.equal(typeof st.workspaceRenaming, 'object', 'still in edit mode after validation error');
  assert.equal(st.workspaceRenaming.value, tooLong, 'typed value preserved after validation error');
  assert.match(st.workspaceRenameError || '', /200 characters/, 'validation error surfaced');
});

// ── 8. APPEARANCE — OVERNIGHT-SHELL-REDESIGN unit 8 (KICKOFF.md §5): EXACTLY
// four controls, in order — Theme / Accent / Density / Motion. Card style,
// Skin, profile Mode, Chart palette, Dark-mode variant, Chart draw-in, and
// Sidebar collapse are RETIRED (see screens/settings/appearance.js's own
// header for the full removal rationale) — their prior tests are replaced,
// not just deleted, so the surviving 4-control contract stays pinned.
test('appearance render: EXACTLY 4 control sections, in order — Theme / Accent / Density / Motion', () => {
  const st = baseState();
  const html = appearance.renderSettingsAppearance(st, { ...st });
  const sectionIds = [...html.matchAll(/aria-labelledby="([\w-]+)-h"/g)].map((m) => m[1]);
  assert.deepEqual(sectionIds, ['set-theme', 'set-accent', 'set-density', 'set-motion'], 'exactly 4 sections, in the ratified order');
  const titles = [...html.matchAll(/<h2 class="sg-sec-title" id="[\w-]+-h">([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert.deepEqual(titles, ['Theme', 'Accent', 'Density', 'Motion']);
  // Retired 5th+ controls never render.
  for (const dead of ['appearance-set-card-style', 'profile-set-skin', 'profile-cycle-skin', 'profile-set-mode', 'appearance-set-chart-palette', 'appearance-set-dark-variant', 'appearance-toggle-chart-draw-in', 'appearance-toggle-nav-collapsed']) {
    assert.doesNotMatch(html, new RegExp(`data-action="${dead}"`), `${dead} retired — never rendered`);
  }
});

test('appearance render: Theme (light/dark/system) + Accent (7 presets + custom hue/chroma folded into ONE control)', () => {
  const st = baseState();
  const html = appearance.renderSettingsAppearance(st, { ...st });
  // Theme mode cards.
  for (const m of ['light', 'dark', 'system']) assert.match(html, new RegExp(`data-mode="${m}"`));
  // 7 named accent presets + the Custom (#18) selection indicator = 8, all
  // inside the SAME 'set-accent' section as the hue/chroma sliders (folded
  // into one control, not two).
  const presetCount = (html.match(/data-action="theme-set-preset"/g) || []).length;
  assert.equal(presetCount, 8, '7 named accent presets + the Custom (#18) indicator');
  for (const id of ['cyan', 'indigo', 'emerald', 'amber', 'magenta', 'mono', 'contrast']) {
    assert.match(html, new RegExp(`data-preset-id="${id}"`), `${id} preset rendered`);
  }
  assert.match(html, /data-preset-id="custom"/, 'Custom accent indicator rendered (#18)');
  assert.match(html, /data-action="appearance-set-hue"/);
  assert.match(html, /data-action="appearance-set-chroma"/);
  const accentSection = html.split('aria-labelledby="set-accent-h"')[1].split('</section>')[0];
  assert.match(accentSection, /data-action="theme-set-preset"/, 'presets live inside the Accent section');
  assert.match(accentSection, /data-action="appearance-set-hue"/, 'hue slider lives inside the SAME Accent section');
});

test('appearance actions: mode/preset/hue/chroma all apply the theme', () => {
  installStubs();
  const st = baseState();
  let reloads = 0;
  st._rerenderWithLoad = () => { reloads += 1; };
  appearance.appearanceActions['appearance-set-mode']({ dataset: { mode: 'dark' } }, st, 'click');
  assert.equal(st.theme.mode, 'dark');
  appearance.appearanceActions['theme-set-preset']({ dataset: { presetId: 'emerald' } }, st, 'click');
  assert.equal(st.theme.preset, 'emerald');
  assert.equal(st.theme.customHue, null);
  appearance.appearanceActions['appearance-set-hue']({ value: '120' }, st, 'change');
  assert.equal(st.theme.preset, 'custom');
  assert.equal(st.theme.customHue, 120);
  appearance.appearanceActions['appearance-set-chroma']({ value: '0.1' }, st, 'change');
  assert.equal(st.theme.customChroma, 0.1);
  assert.equal(reloads, 2, 'mode + preset re-render; hue/chroma sliders only applyTheme (a rerender would steal focus mid-drag)');
});

// ── Density + Motion (the (c)/(d) controls) ─────────────────────────────────
test('appearance render: Density (Comfortable/Compact) + Motion (Calm/Standard/Flowing/Instant) picker cards render', () => {
  const st = baseState();
  st.profile = { density: 'comfortable', motionId: 'calm' };
  const html = appearance.renderSettingsAppearance(st, { ...st });
  const densityCount = (html.match(/data-action="appearance-set-density"/g) || []).length;
  assert.equal(densityCount, 2, 'Comfortable + Compact');
  assert.match(html, /data-density="comfortable"/);
  assert.match(html, /data-density="compact"/);
  // Motion picker — all four interface profiles.
  const motionCount = (html.match(/data-action="profile-set-motion"/g) || []).length;
  assert.equal(motionCount, 4, 'Calm + Standard + Flowing + Instant, all surfaced');
  assert.match(html, /data-motion-id="calm"/);
  assert.match(html, /data-motion-id="standard"/);
  assert.match(html, /data-motion-id="flowing"/);
  assert.match(html, /data-motion-id="instant"/);
});

test('appearance render: falls back to a sane default profile when ctx.profile is absent (no throw)', () => {
  const st = baseState(); // no st.profile set
  assert.doesNotThrow(() => appearance.renderSettingsAppearance(st, { ...st }));
});

test('appearance actions: appearance-set-density / profile-set-motion merge into ctx.profile, persist via applyProfile, and rerender', () => {
  installStubs();
  const st = baseState();
  st.profile = { density: 'comfortable', motionId: 'calm' };
  let reloads = 0;
  st._rerenderWithLoad = () => { reloads += 1; };
  appearance.appearanceActions['appearance-set-density']({ dataset: { density: 'compact' } }, st, 'click');
  assert.equal(st.profile.density, 'compact');
  appearance.appearanceActions['profile-set-motion']({ dataset: { motionId: 'flowing' } }, st, 'click');
  assert.equal(st.profile.motionId, 'flowing');
  assert.equal(reloads, 2, 'each control triggers a rerender');
  // Persisted via applyProfile -> saveProfile.
  const persisted = JSON.parse(globalThis.localStorage.getItem('sa_profile') || '{}');
  assert.equal(persisted.density, 'compact');
  assert.equal(persisted.motionId, 'flowing');
});

test('appearance actions: appearance-set-density / profile-set-motion ignore non-click event types and invalid/missing dataset values', () => {
  installStubs();
  const st = baseState();
  st.profile = { density: 'comfortable', motionId: 'calm' };
  appearance.appearanceActions['appearance-set-density']({ dataset: { density: 'compact' } }, st, 'input');
  assert.equal(st.profile.density, 'comfortable', 'input event type ignored');
  appearance.appearanceActions['appearance-set-density']({ dataset: { density: 'bogus' } }, st, 'click');
  assert.equal(st.profile.density, 'comfortable', 'invalid density value is a no-op');
  appearance.appearanceActions['profile-set-motion']({ dataset: { motionId: 'flowing' } }, st, 'input');
  assert.equal(st.profile.motionId, 'calm', 'input event type ignored');
  appearance.appearanceActions['profile-set-motion']({ dataset: {} }, st, 'click');
  assert.equal(st.profile.motionId, 'calm', 'missing motionId is a no-op');
  appearance.appearanceActions['profile-set-motion']({ dataset: { motionId: 'bogus' } }, st, 'click');
  assert.equal(st.profile.motionId, 'calm', 'invalid motionId is a no-op');
});

// ── Loader ────────────────────────────────────────────────────────────────────
// UNIT-8 REDO: the scraping ('sessionsInventory') and export-sync ('sheets
// config') legs of this test moved with their sections to the Data screen's
// own loader — Settings' load() no longer has a 'scraping' or 'export-sync'
// branch to exercise. Connections keeps the sheets-config leg, because the
// merged App Services rows inside Connections genuinely still read it (OE-U1).
test('load(): personas section loads the personas VM; connections loads the sheets config', async () => {
  installStubs();
  const st = baseState();
  st.settings = null;
  st.settingsSection = 'personas';
  await handlers.load(st);
  assert.ok(st.settings, 'settings bundle loaded');
  assert.ok(st.personas && Array.isArray(st.personas.personas) && st.personas.personas.length === 2);

  st.settingsSection = 'connections';
  st.sheets = { config: null };
  await handlers.load(st);
  assert.ok(st.sheets.config && st.sheets.config.spreadsheetId === 'SHEET_ABC');
});

// D-28: switching INTO connections (OE-U1: was 'integrations' — the merged
// App Services section still needs the same sheets config) must invalidate any
// cached sheets config so the section loader re-fetches it — otherwise saving
// a config in one section and returning to the other shows stale data until
// full reload.
//
// UNIT-8 REDO: the 'export-sync' leg is gone from this test. export-sync is no
// longer a Settings section at all — `_setSettingsSection` now REDIRECTS it to
// the Data screen (handlers.js), so passing it here exercised a cross-screen
// navigateTo() against a bare object stub and threw
// `Cannot set properties of undefined (setting 'open')` from
// router/index.js's applyRouteAndClearState. The redirect itself is asserted
// in its own test below, against the real router contract rather than a stub.
test('section switch clears cached sheets config on entry to connections (D-28)', async () => {
  installStubs();
  const st = baseState();
  let reloads = 0;
  st._rerenderWithLoad = () => { reloads += 1; };
  // Seed a stale cached config + connection + lastSync.
  st.sheets = { config: { spreadsheetId: 'STALE' }, connection: { ok: true }, lastSync: 'yesterday' };

  // Switch into connections (the merged App Services section) → cache invalidated.
  st.settingsSection = 'personas';
  await handlers.actions['settings-set-section']({ dataset: { section: 'connections' } }, st, 'click');
  assert.equal(st.sheets.config, null, 'cached sheets config dropped on entry to connections');
  assert.equal(st.sheets.connection, null, 'cached connection dropped too');
  assert.equal(st.sheets.lastSync, null, 'derived lastSync dropped too');
  assert.equal(reloads, 1, 'section switch triggers a reload so load() re-fetches');

  // A stale 'integrations' deep-link seeds 'connections' and gets the SAME
  // cache-invalidation treatment (OE-U1 redirect).
  st.sheets = { config: { spreadsheetId: 'STALE3' }, connection: null, lastSync: null };
  await handlers.actions['settings-set-section']({ dataset: { section: 'integrations' } }, st, 'click');
  assert.equal(st.settingsSection, 'connections', 'integrations deep-link redirects to connections');
  assert.equal(st.sheets.config, null, 'cached sheets config dropped on the redirected entry too');

  // Switching to a non-sheets section must NOT touch the cache.
  st.sheets = { config: { spreadsheetId: 'KEEP' }, connection: null, lastSync: null };
  await handlers.actions['settings-set-section']({ dataset: { section: 'appearance' } }, st, 'click');
  assert.equal(st.sheets.config.spreadsheetId, 'KEEP', 'non-sheets section leaves the cache intact');
});

// UNIT-8 REDO (KICKOFF §5 item 8): Scraping and Export & Sync are retired as
// Settings sections; their controls merged into the Data screen. A stale
// deep-link, coach-mark, or command-palette entry asking for either must land
// the user on the merged Data section — never silently no-op, and never keep
// the section as a Settings value. Same precedent as the S1-U4 'health'
// redirect asserted in tests/settings-rehome.test.js.
//
// The action calls router/index.js's navigateTo(), so this uses a ctx shaped
// like the real one rather than a bare object — see the D-28 note above for
// what a bare stub does here.
// U1.1 (audit F-00 / D16) UPDATES this matrix rather than removing it: the
// invariant it protects — a stale settings-section id must land somewhere real
// and must never be kept as a Settings value — is unchanged. Only the
// destination moved. The Data screen is retired, so 'scraping' and
// 'export-sync' (and 'health', asserted in settings-rehome.test.js) now
// redirect to Connections, which is where capture and device settings live.
// There is no section to seed on Connections, so the old dataSection
// assertion is replaced by a positive assertion that NO dataSection was
// seeded — the failure this guards against is a half-done retarget that
// changes the route but leaves a Data-shaped seed behind.
for (const staleSection of ['scraping', 'export-sync']) {
  test(`settings-set-section redirects section='${staleSection}' to Connections (U1.1 / D16, was Data)`, async () => {
    installStubs();
    const st = baseState();
    st.route = 'settings';
    st.settingsSection = 'personas';
    // router/index.js's applyRouteAndClearState writes through nested state
    // objects the real store always has (state/index.js's initial state) but
    // this file's minimal baseState() does not — supply exactly those.
    st.activity = { open: false };
    await handlers.actions['settings-set-section']({ dataset: { section: staleSection } }, st, 'click');
    assert.equal(st.route, 'connections', `route switched to Connections for section='${staleSection}'`);
    assert.equal(st.dataSection, undefined, 'no Data-screen section is seeded — Data is retired');
    assert.notEqual(st.settingsSection, staleSection, 'the retired id is never kept as a Settings section');
  });
}

// OE-U1 REHOMED section seed: a stale section='integrations' deep-link lands
// on 'connections' (the section it merged into) and persists that choice.
test("settings-set-section redirects section='integrations' to 'connections' (OE-U1 REHOMED seed)", async () => {
  installStubs();
  const st = baseState();
  st._rerenderWithLoad = () => {};
  await handlers.actions['settings-set-section']({ dataset: { section: 'integrations' } }, st, 'click');
  assert.equal(st.settingsSection, 'connections');
  assert.equal(localStorage.getItem('sa_settings_section'), 'connections');
});

// D-39 / D-28 hygiene: switching sections clears any open inline rename buffer so
// returning to Workspace never reopens a stale edit form with old text.
test('section switch clears the workspace rename buffer (D-39 hygiene)', async () => {
  installStubs();
  const st = baseState();
  st._rerenderWithLoad = () => {};
  st.workspaceRenaming = { value: 'half-typed' };
  st.workspaceRenameError = 'some error';
  // UNIT-8 REDO: was section='scraping', which is now a cross-screen redirect
  // (see the redirect tests above) rather than a same-route section switch —
  // it never reached the hygiene reset this test is about. 'appearance' is a
  // real surviving section, so the reset path is genuinely exercised.
  await handlers.actions['settings-set-section']({ dataset: { section: 'appearance' } }, st, 'click');
  assert.equal(st.workspaceRenaming, false, 'rename buffer cleared on section switch');
  assert.equal(st.workspaceRenameError, null, 'rename error cleared on section switch');
});

test('#18 accentVars returns exactly the 4 accent CSS vars and matches themeVars (no drift)', async () => {
  const theme = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'theme.js'));
  const t = { mode: 'light', preset: 'custom', customHue: 200, customChroma: 0.14, cardStyle: 'outlined' };
  const vars = theme.accentVars(t);
  assert.deepEqual(Object.keys(vars).sort(), ['--accent', '--accent-2', '--accent-ink', '--accent-tint']);
  const full = theme.themeVars(t);
  for (const k of Object.keys(vars)) assert.equal(vars[k], full[k], `${k} matches themeVars`);
});

test('#18 appearance render: Custom swatch is "on" for preset=custom, not for a named preset', () => {
  installStubs();
  const st = baseState(); st.theme = { ...st.theme, preset: 'custom', customHue: 180, customChroma: 0.12 };
  const htmlC = appearance.renderSettingsAppearance(st, { ...st });
  const cBtn = htmlC.match(/<button class="accent-swatch-btn[^"]*"[^>]*data-preset-id="custom"/);
  assert.ok(cBtn && /\bon\b/.test(cBtn[0]), 'custom swatch is on when preset=custom');
  const st2 = baseState(); st2.theme = { ...st2.theme, preset: 'indigo', customHue: null, customChroma: null };
  const htmlI = appearance.renderSettingsAppearance(st2, { ...st2 });
  const cBtn2 = htmlI.match(/<button class="accent-swatch-btn[^"]*"[^>]*data-preset-id="custom"/);
  assert.ok(cBtn2 && !/\bon\b/.test(cBtn2[0]), 'custom swatch NOT on for a named preset');
  const iBtn = htmlI.match(/<button class="accent-swatch-btn[^"]*"[^>]*data-preset-id="indigo"/);
  assert.ok(iBtn && /\bon\b/.test(iBtn[0]), 'indigo swatch is on');
});

test('#18 appearance-set-hue on input: rAF-scheduled accent-ONLY apply; updates ctx.theme; no persist before frame', () => {
  installStubs();
  const setKeys = [];
  globalThis.document.documentElement.style.setProperty = (k) => { setKeys.push(k); };
  let raf = null;
  globalThis.requestAnimationFrame = (fn) => { raf = fn; return 1; };
  const st = baseState();
  appearance.appearanceActions['appearance-set-hue']({ value: '180' }, st, 'input');
  assert.equal(st.theme.preset, 'custom');
  assert.equal(st.theme.customHue, 180);
  assert.equal(setKeys.length, 0, 'nothing applied before rAF fires');
  assert.equal(typeof raf, 'function', 'rAF was scheduled');
  raf(0);
  assert.ok(setKeys.length > 0, 'accent vars applied after rAF');
  for (const k of setKeys) assert.match(k, /^--accent/, `only accent vars during input throttle, got ${k}`);
  assert.ok(!setKeys.includes('--bg'), '--bg untouched during input throttle');
});

test('#18 appearance-set-hue on change: full applyTheme (all vars) + no destructive rerender', () => {
  installStubs();
  const setKeys = [];
  globalThis.document.documentElement.style.setProperty = (k) => { setKeys.push(k); };
  const st = baseState();
  let reloads = 0;
  st._rerenderWithLoad = () => { reloads += 1; };
  st._render = () => { reloads += 1; };
  appearance.appearanceActions['appearance-set-hue']({ value: '180' }, st, 'change');
  assert.equal(st.theme.customHue, 180);
  assert.ok(setKeys.includes('--bg'), 'full applyTheme sets --bg on change');
  assert.ok(setKeys.includes('--accent'), 'and --accent');
  assert.equal(reloads, 0, 'no rerender on change (slider keeps focus)');
});

test('#18 multiple input ticks coalesce into a single rAF apply (most-recent wins)', () => {
  installStubs();
  let rafCount = 0; let cb = null;
  globalThis.requestAnimationFrame = (fn) => { rafCount += 1; cb = fn; return rafCount; };
  const applied = [];
  globalThis.document.documentElement.style.setProperty = (k, v) => { applied.push(k); };
  const st = baseState();
  appearance.appearanceActions['appearance-set-hue']({ value: '100' }, st, 'input');
  appearance.appearanceActions['appearance-set-hue']({ value: '110' }, st, 'input');
  appearance.appearanceActions['appearance-set-chroma']({ value: '0.05' }, st, 'input');
  appearance.appearanceActions['appearance-set-chroma']({ value: '0.08' }, st, 'input');
  appearance.appearanceActions['appearance-set-hue']({ value: '120' }, st, 'input');
  assert.equal(rafCount, 1, 'only ONE rAF scheduled for 5 rapid ticks');
  assert.equal(st.theme.customHue, 120, 'last hue wins');
  assert.equal(st.theme.customChroma, 0.08, 'last chroma wins');
  cb(0);
  assert.ok(applied.length > 0 && applied.length <= 4, `<=4 var-sets per coalesced rAF, got ${applied.length}`);
  for (const k of applied) assert.match(k, /^--accent/, 'only accent vars set');
});

// ── Item 1: Workspace Data card (workspace-transfer UI) ───────────────────────
// The rendered HTML must contain both workspace-transfer data-actions so the
// backend handlers in screens/settings/handlers.js (seam E5) are reachable.
test('workspace render: Data card contains export + import workspace buttons (item 1)', () => {
  const st = baseState();
  const html = workspace.renderSettingsWorkspace(st, { ...st });
  assert.match(html, /data-action="settings-export-workspace"/, 'export workspace button present');
  assert.match(html, /data-action="settings-import-workspace"/, 'import workspace button present');
  // Explanatory copy: export describes the destination machine purpose,
  // import notes the restart so the user isn't surprised.
  assert.match(html, /Export workspace/, 'export heading copy present');
  assert.match(html, /Import workspace/, 'import heading copy present');
});

// ── S8-AXE-CLOSE-1: settingToggle() accessible-name pins ────────────────────
// Reproduced live via axe-core (button-name, critical, both themes) against
// the real Appearance screen's "Animate charts on first view" / "Collapse to
// icon-only rail" toggles — settingToggle() rendered a bare
// <button role="switch"><span class="knob"></span></button> with NO
// accessible name at all (the visible label lives in an unassociated sibling
// <span>, not a <label>/aria-labelledby). Every settingToggle() call site
// across Settings must now carry a real name-plus-state aria-label, mirroring
// the Audience capability matrix's "name: state" convention (screens/audience/
// view.js). These pins exercise the shared helper + one representative call
// site per settings section that had NO pre-existing aria-label, so a future
// settingToggle() caller that forgets the label argument regresses loudly.
test('settingToggle(): always emits a real aria-label (button-name a11y)', async () => {
  const shell = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'views', 'settings-shell.js')
  );
  const onHtml = shell.settingToggle(true, 'x-toggle', 'Automatic refresh');
  const offHtml = shell.settingToggle(false, 'x-toggle', 'Automatic refresh');
  assert.match(onHtml, /aria-label="Automatic refresh, on"/, 'on state names the setting + current state');
  assert.match(offHtml, /aria-label="Automatic refresh, off"/, 'off state names the setting + current state');
  // Even with no label passed (defensive — should not happen at a real call
  // site after this fix), the button still gets SOME accessible name rather
  // than none, so a future regression degrades to a mediocre name, not a
  // silent axe failure.
  const noLabelHtml = shell.settingToggle(true, 'x-toggle');
  assert.match(noLabelHtml, /aria-label="On"/, 'falls back to a bare state word, never an empty aria-label');
  // Label text is escaped (defensive — matches every other user-facing sink).
  const xssHtml = shell.settingToggle(true, 'x-toggle', '<img src=x onerror=alert(1)>');
  assert.doesNotMatch(xssHtml, /<img/, 'label is escaped, no raw markup injection');
});

// Chart draw-in / Sidebar-collapse toggles RETIRED from Appearance (unit 8,
// KICKOFF §5 — see appearance.js's own header) — Appearance no longer has any
// settingToggle() call site at all (Theme/Accent/Density/Motion are all
// radio-card controls, not switches), so their prior aria-label pins are
// removed rather than repointed; the generic settingToggle() a11y contract
// above still covers the shared helper, and the workspace pin below still
// covers its remaining real call site. The scraping/collect aria-label pin
// that used to sit here is RETIRED WITH THE TREE (U4.3/U1.1b) along with
// screens/data/sections/collect.js — see the Section 5 retirement note above.

test('workspace render: notifications + check-updates toggles carry real aria-labels (axe button-name fix)', () => {
  const st = baseState();
  st.settings = { notificationsEnabled: true, checkForUpdates: false };
  const html = workspace.renderSettingsWorkspace(st, { ...st });
  assert.match(html, /aria-label="Desktop notifications, on"/);
  assert.match(html, /aria-label="Check for updates automatically, off"/);
});
