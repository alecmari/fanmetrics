'use strict';

// U3.1 — Settings · Personas reachability (audit F-02) + the supported
// Artist/Manager mode control (audit F-03).
//
// WHAT THESE PIN, AND WHY EACH ONE IS HERE
//
//   F-02.  `screens/settings/personas.js` was complete and worked, and the
//          shipped app had no way to reach it: the rail chassis is the only
//          navigation into Settings and its table had no `personas` item.
//          A test that only checked "the module exports a render function"
//          would have passed for the whole time the surface was orphaned, so
//          the assertions below are about REACHABILITY — the rail offers it,
//          the registry resolves it, and the chassis draws the real body
//          rather than the typed-absent "not in this build" state.
//
//   F-03.  The `Mode` row rendered "decision pending" with no control, on the
//          reading that nothing stored an app mode. The value was stored and
//          fully wired all along; only the control was missing, which is why
//          the roster's locked state had nowhere to send anyone. These
//          assertions pin the three properties that make the new control safe:
//          it offers exactly the modes the profile system publishes as
//          choosable, it refuses anything else, and it never reaches around
//          the profile system's own save path to this Mac's storage.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

function modulePath(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

function readRenderer(rel) {
  return fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', rel), 'utf8');
}

// ── Stubs ────────────────────────────────────────────────────────────────────

const PERSONAS_VM = {
  personas: [
    {
      id: 'p1',
      name: 'Main',
      isPrimary: true,
      platformCount: 1,
      followersDisplay: '1,234',
      platforms: [
        {
          platformKey: 'instagram',
          basePlatform: 'instagram',
          label: 'Instagram',
          username: '@test',
          followersDisplay: '1,234',
        },
      ],
    },
  ],
};

function installStubs() {
  globalThis.window = {
    api: {
      v2: {
        personas: {
          list: async () => JSON.parse(JSON.stringify(PERSONAS_VM)),
          create: async () => ({ ok: true }),
          update: async () => ({ ok: true }),
          delete: async () => ({ ok: true }),
          assignPlatform: async () => ({ ok: true }),
        },
        workspace: { load: async () => ({ name: null, timezone: null, artists: [] }) },
        discography: { load: async () => ({ releases: [] }) },
      },
      settings: { load: async () => ({}), patch: async () => ({ ok: true }) },
      accounts: { deletePlatform: async () => ({ ok: true }) },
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
  if (typeof globalThis.Intl === 'undefined') {
    globalThis.Intl = {
      DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: 'UTC' }) }),
      supportedValuesOf: () => ['UTC'],
    };
  }
}

let rail; let view; let workspaceSection; let personasSection; let profile;

test.before(async () => {
  installStubs();
  rail = await import(modulePath('screens/settings/rail.js'));
  view = await import(modulePath('screens/settings/view.js'));
  profile = await import(modulePath('profile.js'));
  // Import order matters exactly as it does at boot: `view.js` must be fully
  // evaluated before any section registers into its map.
  workspaceSection = await import(modulePath('screens/settings/sections/workspace.js'));
  personasSection = await import(modulePath('screens/settings/sections/personas.js'));
  // 2026-09-25 optimize-16 w1a: pages register; Personas is on Artists.
  await import(modulePath('screens/settings/pages/artists.js'));
});

// ── F-02 · reachability ──────────────────────────────────────────────────────

// 2026-09-25 optimize-16 w1a (DESIGN-1.6 §5.9): Personas is no longer its
// own rail section — it is a panel of Settings › Artists, and the retired id
// `personas` resolves there through the one alias table.
test('`personas` still resolves: the alias table sends it to Artists', () => {
  assert.equal(rail.isSettingsSection('personas'), true);
  assert.equal(rail.resolveSettingsSection('personas'), 'artists');
  assert.ok(!rail.SETTINGS_SECTION_IDS.includes('personas'), 'not a page of its own');
  assert.equal(rail.SETTINGS_SECTION_LABELS.artists, 'Artists');
  assert.equal(rail.SETTINGS_DEFAULT_SECTION, 'general');
});

test('the sidebar marks Artists current when `personas` is the linked id', () => {
  const html = rail.renderSettingsSidebar({ activeId: 'personas' });
  assert.match(html, /data-id="artists"[^>]*aria-current="page"/);
  assert.doesNotMatch(html, /data-id="personas"/);
});

test('the Personas section registers and draws its real body, not the typed-absent state', () => {
  assert.ok(view.hasSettingsSection('personas'), 'no section body registered for `personas`');
  assert.ok(view.registeredSettingsSections().includes('artists')); // 2026-09-25 optimize-16 w1a

  const html = view.renderSettingsChassis(
    { personas: PERSONAS_VM },
    { settingsSectionId: 'personas', activeArtistId: 'acct-1' },
  );

  assert.match(html, /data-section="artists"/); // 2026-09-25 optimize-16 w1a: the alias home
  assert.match(html, /data-panel="pe-personas"/);
  assert.match(html, /class="sn-title"/, 'the section head is missing — the pixel marker would fail');
  assert.match(html, /id="set-personas-h"/, 'the delegated Personas body did not render');
  assert.match(html, /data-action="persona-create-open"/, 'the real CRUD affordances are absent');
  assert.ok(
    !/is not in this build/.test(html),
    'the chassis fell back to the typed-absent body — the section did not register',
  );
  // LIVE-QA REGRESSION GUARD. Every assertion above this line passed while the
  // section drew "No personas yet" over a workspace that HAS a persona: the
  // head, the create affordance and the section wrapper all render for an
  // empty roster too. The only assertion that can tell the two apart is one
  // about the DATA, so the roster's own row is what is pinned here.
  assert.match(html, /Main/, 'the persona in the VM did not reach the rendered roster');
  assert.ok(
    !/No personas yet/.test(html),
    'the section drew its empty state over a VM that carries a persona — the exact '
    + 'live-QA defect (the wrapper unwrapped `.personas` a second time)',
  );
});

test('the section DELEGATES: it renders the same body the standalone module does', async () => {
  const standalone = await import(modulePath('screens/settings/personas.js'));
  const ctx = { activeArtistId: 'acct-1' };
  // `renderSettingsPersonas(state, ctx)` takes a STATE-shaped object and reads
  // `state.personas` — it predates the chassis and is still called that way by
  // screens/settings/index.js's SECTIONS map. This call used to hand it
  // PERSONAS_VM directly, which made `direct` the EMPTY body; the wrapper made
  // the same mistake, the two empty bodies matched, and the equality this test
  // asserts held while both sides were wrong. Both sides now pass the shape the
  // function documents.
  const direct = standalone.renderSettingsPersonas({ personas: PERSONAS_VM }, ctx);
  assert.match(direct, /Main/, 'the fixture must produce a NON-empty body, or this test proves nothing');
  const section = personasSection.renderPersonasSection({ personas: PERSONAS_VM }, ctx);
  // 2026-09-25 optimize-16 w1a: the delegated body sits inside the Personas
  // panel's plate, so it is contained rather than trailing.
  assert.ok(
    section.includes(direct),
    'the section body is not the delegated render — a second copy of persona CRUD is exactly '
    + 'what the recorded debt forbade',
  );
});

test('the section load() publishes ONE personas VM to both readers', async () => {
  const state = { activeArtistId: 'acct-1', settingsChassis: { role: 'admin' } };
  await personasSection.loadPersonasSection(state);
  assert.ok(Array.isArray(state.personas.personas));
  assert.equal(state.personas.personas.length, 1);
  assert.equal(
    state.settingsChassis.personas, state.personas,
    'the chassis VM and state.personas are different objects — they can disagree',
  );
  assert.equal(state.settingsChassis.role, 'admin', 'load() clobbered the chassis spine');
});

test('the section load() draws an empty roster rather than another artist’s, with no artist selected', async () => {
  const state = { activeArtistId: null, settingsChassis: null };
  await personasSection.loadPersonasSection(state);
  assert.deepEqual(state.personas, { personas: [] });
});

// ── F-03 · the mode control ──────────────────────────────────────────────────

function renderWorkspace({ role = 'admin', modeId = 'artist' } = {}) {
  return workspaceSection.renderWorkspaceSection(null, {
    workspace: { name: null, timezone: null, artists: [], role },
    profile: { ...profile.DEFAULT_PROFILE, modeId },
  });
}

test('the Mode row offers EXACTLY the profile system’s choosable modes', () => {
  const html = renderWorkspace();
  assert.match(html, /data-action="workspace-set-mode"/, 'the Mode row still has no control');

  const offered = [...html.matchAll(/data-action="workspace-set-mode" data-value="([a-z-]+)"/g)]
    .map((m) => m[1]);
  assert.deepEqual(
    offered, profile.MODE_DEFS.map((m) => m.id),
    'the picker and the profile system’s published list have drifted apart',
  );
  assert.ok(
    !offered.includes('campaign'),
    'campaign is offered in the picker — it is transient by construction and must never be chosen',
  );
});

test('the Mode row no longer claims an unruled decision, and the rail badge goes with it', () => {
  const html = renderWorkspace();
  assert.ok(!/decision pending/.test(html), 'the Mode row still reports a decision that has been ruled');
  assert.equal(
    workspaceSection.workspaceBadge(), null,
    'the section still reports a pending-decision badge nobody can act on',
  );
});

test('the handler REFUSES an id outside the choosable set, and writes nothing', async () => {
  globalThis.localStorage.clear();
  const ctx = { profile: { ...profile.DEFAULT_PROFILE } };
  const handler = workspaceSection.workspaceSectionActions['workspace-set-mode'];

  for (const hostile of ['campaign', 'admin', '', 'ARTIST', null]) {
    await handler({ dataset: { value: hostile } }, ctx, 'click');
  }

  assert.equal(
    globalThis.localStorage.getItem('sa_profile'), null,
    'a refused mode still reached this Mac’s storage',
  );
  assert.equal(profile.loadProfile().modeId, 'artist', 'the stored mode changed on a refused id');
  assert.equal(ctx.profile.modeId, 'artist', 'the in-memory profile changed on a refused id');
});

test('choosing Manager round-trips through the profile system and lands the roster', async () => {
  globalThis.localStorage.clear();
  let reloaded = 0;
  const ctx = {
    profile: { ...profile.DEFAULT_PROFILE },
    _rerenderWithLoad: () => { reloaded += 1; },
  };
  const handler = workspaceSection.workspaceSectionActions['workspace-set-mode'];

  await handler({ dataset: { value: 'manager' } }, ctx, 'click');

  assert.equal(profile.loadProfile().modeId, 'manager', 'the choice did not reach disk');
  assert.equal(ctx.profile.modeId, 'manager', 'the shared profile was not republished');
  assert.notEqual(ctx.profile, profile.DEFAULT_PROFILE);
  assert.equal(reloaded, 1, 'the surface did not repaint through the shared reload hook');
  // The whole point of the choice: Manager mode opens on the roster, which is
  // the surface that had no way to be reached before this control existed.
  assert.equal(profile.MODE_CONFIGS.manager.landingRoute, 'roster');

  // …and the picker now shows Manager as the pressed segment.
  const html = renderWorkspace({ modeId: 'manager' });
  const managerAt = html.indexOf('data-value="manager"');
  assert.ok(managerAt > 0, 'the Manager segment is not drawn');
  const managerBtn = html.slice(managerAt - 200, managerAt);
  assert.match(managerBtn, /aria-pressed="true"/, 'Manager is not announced as the current value');
});

test('a non-admin role renders NO enabled control, and says why in customer words', () => {
  const html = renderWorkspace({ role: 'member' });
  assert.ok(
    !/workspace-set-mode/.test(html),
    'a non-admin still gets a live mode control',
  );
  assert.match(html, /Mode/);
  assert.match(html, /administrator/, 'the read-only row does not say why it is read-only');
  // An unknown role is NOT a refusal — a record that has not loaded has not
  // said no, which is the posture the rest of the app already takes.
  assert.match(renderWorkspace({ role: null }), /data-action="workspace-set-mode"/);
});

test('a running campaign is explained, never shown as an unpressed picker', () => {
  const html = renderWorkspace({ modeId: 'campaign' });
  assert.ok(!/workspace-set-mode/.test(html), 'the picker renders with nothing pressed during a campaign');
  assert.match(html, /campaign is running/i);
});

// ── the copy this unit owes other surfaces ───────────────────────────────────

// 2026-09-25 optimize-16 w2b1 (u210): RETIRED with the markup it pinned — Roster is in the main nav for every role (DESIGN-1.6 §5.1), so it has no locked state any more (screens/roster/adapter.js canSeeRoster).
//   was: test('Roster’s locked state names the destination that now exists')

test('the Workspace section prints no filenames, channels or decision codes', () => {
  const html = renderWorkspace();
  for (const leak of ['.js', 'window.api', 'read-model', 'PORT-MAP', 'R-P3', 'SD-U', 'D-U7']) {
    assert.ok(
      !html.includes(leak),
      `the rendered Workspace section shows "${leak}" to the customer`,
    );
  }
});
