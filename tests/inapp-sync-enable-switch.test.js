'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// 1.0.2 — THE IN-APP SYNC ENABLE SWITCH, END TO END.
//
// Owner ruling, FU-SY-9 step 6 ENABLE GATE, 2026-08-10 (ops/plan-102/
// EXECUTION-LOG.md): team sync is ENABLED in the 1.0.2 build. Two things had to
// change for that ruling to be true of the shipped product rather than of a
// document:
//
//   1. the ABSENT-key default flipped from OFF to ON
//      (electron/ipc-handlers.js, `INAPP_SYNC_DEFAULT_ENABLED`), and
//   2. the switch grew an owner-facing control, because until now
//      `inappSyncEnabled` had NO renderer writer at all — enabling sync on a
//      teammate's Mac meant hand-editing a JSON file inside that install's
//      userData directory, which the onboarding runbook had to document as the
//      only procedure and flag as a defect.
//
// The default itself is pinned next to the off-state census it changed, in
// tests/fu-sy-6-sync-off-state.test.js (`DEFAULT-ON` block + the kill-switch
// survival test). THIS file owns the control:
//
//   · the reader's truth table, including the three shapes a default-ON reader
//     could plausibly get wrong (absent, malformed, hostile);
//   · the adapter — one settings key, boolean-coerced, refusals as values;
//   · the ROUND TRIP through the REAL `validateSettingsPatch`, so the control is
//     proven to move through the validated patch path and not around it;
//   · the view — rendered in both states, delegated, escaped, honest about what
//     turning it on does NOT do;
//   · no dead control — the action name resolves in the MERGED settings action
//     map that `registerActions` actually receives.
// ─────────────────────────────────────────────────────────────────────────────

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ── The main process, loaded for real ───────────────────────────────────────
//
// This file asserts that the renderer's control and the main process's gate
// agree, so it loads the REAL `electron/ipc-handlers.js` rather than restating
// its constants. `app.getPath` is pointed at a throwaway temp directory: nothing
// here reads or writes the owner's userData, and no handler is registered —
// only the module's exported reader and constants are used.
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'inapp-sync-switch-'));
process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

function stubCache(specifier, exports) {
  try {
    const resolved = require.resolve(specifier);
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  } catch (_) { /* optional dep */ }
}

stubCache('electron-log', { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} });
stubCache('electron', {
  ipcMain: { handle: () => {}, on: () => {}, removeAllListeners: () => {} },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  shell: { openExternal: async () => {} },
  app: { getPath: () => TEST_BASE, getVersion: () => '0.0.0-test', isPackaged: false },
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: { invoke: () => Promise.resolve(), on: () => {}, removeListener: () => {}, removeAllListeners: () => {} },
});

const ipc = require('../electron/ipc-handlers.js');
const { validateSettingsPatch } = require('../electron/shared/validate.js');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

let renderSettingsAccount;
let accountActions;
let adapter;
let settingsHandlers;

test.before(async () => {
  const mod = await import(rendererUrl('screens/settings/account.js'));
  renderSettingsAccount = mod.renderSettingsAccount;
  accountActions = mod.accountActions;
  adapter = await import(rendererUrl('adapters/identity-adapter.js'));
  settingsHandlers = await import(rendererUrl('screens/settings/handlers.js'));
});

afterEach(() => {
  delete globalThis.window;
  delete globalThis.document;
});

// A VM in the shape `loadIdentityVM()` returns. `enabled` is the only field
// this file cares about; everything else is the minimum the view reads.
function vm(over = {}) {
  return {
    available: true,
    enabled: true,
    configKnown: true,
    signedIn: false,
    email: null,
    uid: null,
    signedInAt: null,
    established: false,
    orgId: null,
    deviceRowId: null,
    installId: null,
    deviceId: null,
    adminWriterDeviceId: null,
    isWriter: false,
    legacySessionPresent: false,
    encryptionAvailable: true,
    config: { ok: true, reason: 'ok' },
    wiring: { orgId: null, deviceId: null, installId: null, adminWriterDeviceId: null },
    schemaVersion: 1,
    ...over,
  };
}

const OFF_VM = () => vm({
  enabled: false,
  configKnown: false,
  disabledReason: { code: 'E_INAPP_SYNC_DISABLED', message: 'In-app sync is turned off on this Mac.' },
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. THE READER — the truth table the default flip rewrote
// ═══════════════════════════════════════════════════════════════════════════

test('reader: the pure predicate is the WHOLE rule — absent is the build default, malformed is OFF, boolean is itself', () => {
  const from = ipc._inappSyncEnabledFrom;
  const DEFAULT = ipc.INAPP_SYNC_DEFAULT_ENABLED;

  assert.equal(from({ inappSyncEnabled: true }), true, 'an explicit true is on');
  assert.equal(from({ inappSyncEnabled: false }), false, 'an explicit false is off — the kill switch is real');
  assert.equal(from({ aiEnabled: false }), DEFAULT, 'an absent key takes the build default');
  assert.equal(from({}), DEFAULT, 'an empty settings object is still "never expressed a preference"');
  assert.equal(from(null), false, 'a null settings object is off');
  assert.equal(from(undefined), false, 'an undefined settings object is off');

  // Present but not a boolean. `validateSettingsPatch` refuses to persist any of
  // these, so only a hand-edited file produces one — and garbage is not
  // permission to sync, in EITHER direction of truthiness.
  for (const bad of ['true', 'false', 1, 0, -1, [], {}, null]) {
    assert.equal(
      from({ inappSyncEnabled: bad }),
      false,
      `a present non-boolean (${JSON.stringify(bad)}) must read OFF, not as the default`,
    );
  }
});

test('reader: the settings-patch validator and the reader agree about what a boolean is', () => {
  // The two halves of one rule: the validator decides what may be WRITTEN, the
  // reader decides what a written value MEANS. If the validator ever started
  // normalizing (a string 'true' into true, say), the reader's malformed-is-OFF
  // branch would be dead code guarding nothing. Both directions, one test.
  assert.deepEqual(validateSettingsPatch({ [ipc.INAPP_SYNC_SETTING_KEY]: true }), { inappSyncEnabled: true });
  assert.deepEqual(validateSettingsPatch({ [ipc.INAPP_SYNC_SETTING_KEY]: false }), { inappSyncEnabled: false });
  for (const bad of ['true', 1, 0, null, [], {}]) {
    assert.throws(
      () => validateSettingsPatch({ [ipc.INAPP_SYNC_SETTING_KEY]: bad }),
      /inappSyncEnabled must be a boolean/,
      `the validator must refuse ${JSON.stringify(bad)} rather than normalize it`,
    );
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. THE ADAPTER
// ═══════════════════════════════════════════════════════════════════════════

test('adapter: the renderer and the main process name the SAME settings key', () => {
  assert.equal(
    adapter.INAPP_SYNC_SETTING_KEY,
    ipc.INAPP_SYNC_SETTING_KEY,
    'a renamed key on one side would ship a control that writes a setting nothing reads',
  );
});

test('adapter: setInappSyncEnabled writes exactly one strictly-boolean key', async () => {
  const seen = [];
  globalThis.window = { api: { settings: { patch: async (p) => { seen.push(p); return { success: true, revision: 7 }; } } } };

  assert.deepEqual(await adapter.setInappSyncEnabled(true), { ok: true });
  assert.deepEqual(await adapter.setInappSyncEnabled(false), { ok: true });
  // A truthy non-boolean from a future caller must not become `true` on the
  // wire — the main process would refuse it, and a refusal the user cannot act
  // on is worse than a control that never sent it.
  assert.deepEqual(await adapter.setInappSyncEnabled('yes'), { ok: true });

  assert.deepEqual(seen, [
    { inappSyncEnabled: true },
    { inappSyncEnabled: false },
    { inappSyncEnabled: false },
  ]);
  for (const p of seen) {
    assert.deepEqual(Object.keys(p), ['inappSyncEnabled'], 'no other key may ride along');
    assert.equal(typeof p.inappSyncEnabled, 'boolean');
  }
});

test('adapter: a refused, a thrown and an EMPTY answer are all failures — never a silent success', async () => {
  globalThis.window = {
    api: { settings: { patch: async () => ({ success: false, error: 'Settings file is corrupt.', code: 'BLOCKED' }) } },
  };
  const refused = await adapter.setInappSyncEnabled(true);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'BLOCKED');
  assert.equal(refused.message, 'Settings file is corrupt.');

  globalThis.window = { api: { settings: { patch: async () => { throw Object.assign(new Error('bridge died'), { code: 'E_IPC' }); } } } };
  const threw = await adapter.setInappSyncEnabled(true);
  assert.equal(threw.ok, false);
  assert.equal(threw.code, 'E_IPC');
  assert.equal(threw.message, 'bridge died');

  // THE ONE THAT WOULD HAVE SLIPPED THROUGH A `!res.success === false` CHECK.
  // A channel that answered nothing proves nothing, and reporting success here
  // would leave the toggle showing a state that was never persisted.
  globalThis.window = { api: { settings: { patch: async () => undefined } } };
  const empty = await adapter.setInappSyncEnabled(true);
  assert.equal(empty.ok, false, 'an absent envelope is not a success');

  globalThis.window = { api: {} };
  const noApi = await adapter.setInappSyncEnabled(true);
  assert.equal(noApi.ok, false);
  assert.equal(noApi.code, 'E_SETTINGS_API_UNAVAILABLE');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE ROUND TRIP — through the REAL validator, into a real settings object
// ═══════════════════════════════════════════════════════════════════════════

// A stand-in for the main process's SETTINGS.PATCH handler + settings store:
// the REAL `validateSettingsPatch` in front of a shallow merge, which is
// exactly `electron/ipc-handlers.js`'s handler shape and
// `savePartialSettings`'s merge semantics. Nothing about the key is special-
// cased here — if the allow-list ever dropped it, this fake refuses too.
function fakeMainProcess(initial = {}) {
  const disk = { ...initial };
  return {
    disk,
    patch: async (p) => {
      let sanitized;
      try {
        sanitized = validateSettingsPatch(p);
      } catch (err) {
        return { success: false, error: err.message, code: 'INVALID_PATCH' };
      }
      Object.assign(disk, sanitized);
      disk._revision = (typeof disk._revision === 'number' ? disk._revision : 0) + 1;
      return { success: true, revision: disk._revision };
    },
  };
}

test('round trip: clicking the control ON persists a boolean true through the validated patch path', async () => {
  const main = fakeMainProcess({ aiEnabled: false });
  globalThis.window = { api: { settings: { patch: main.patch } } };

  // Precondition: an install that never set the key already reads as the 1.0.2
  // default. The control is what makes the OTHER two states reachable.
  assert.equal(ipc._inappSyncEnabledFrom(main.disk), ipc.INAPP_SYNC_DEFAULT_ENABLED);

  const ctx = { cloudIdentity: OFF_VM(), cloudIdentityBusy: false, cloudIdentityNotice: null, _render: () => {} };
  let vmEnabled = false;
  // The identity bridge the section re-reads through after the write. It answers
  // from the fake disk, so the toggle's next state comes from the same value
  // that was actually persisted — not from an optimistic local flip.
  globalThis.window.api.v2 = {
    identity: {
      describe: async () => {
        vmEnabled = ipc._inappSyncEnabledFrom(main.disk);
        return vmEnabled
          ? { ok: true, identity: { signedIn: false, config: { ok: true, reason: 'ok' }, wiring: {} } }
          : { error: 'In-app sync is turned off on this Mac.', code: 'E_INAPP_SYNC_DISABLED' };
      },
    },
  };

  await accountActions['identity-sync-switch']({ dataset: { on: 'true' } }, ctx, 'click');

  assert.equal(main.disk.inappSyncEnabled, true, 'the boolean landed on disk');
  assert.equal(typeof main.disk.inappSyncEnabled, 'boolean');
  assert.equal(ipc._inappSyncEnabledFrom(main.disk), true, 'and the main process\'s own reader agrees');
  assert.equal(vmEnabled, true, 'the section re-read the switch state after writing it');
  assert.equal(ctx.cloudIdentity.enabled, true, 'the VM the view renders came back enabled');
  assert.equal(ctx.cloudIdentityNotice.kind, 'success');
  assert.equal(ctx.cloudIdentityBusy, false, 'the busy flag is always released');
});

test('round trip: clicking the control OFF persists a boolean false — the kill switch is reachable from the UI', async () => {
  const main = fakeMainProcess({ aiEnabled: false, inappSyncEnabled: true });
  globalThis.window = {
    api: {
      settings: { patch: main.patch },
      v2: {
        identity: {
          describe: async () => (ipc._inappSyncEnabledFrom(main.disk)
            ? { ok: true, identity: { signedIn: false, config: { ok: true, reason: 'ok' }, wiring: {} } }
            : { error: 'In-app sync is turned off on this Mac.', code: 'E_INAPP_SYNC_DISABLED' }),
        },
      },
    },
  };

  const ctx = { cloudIdentity: vm(), cloudIdentityBusy: false, cloudIdentityNotice: null, _render: () => {} };
  await accountActions['identity-sync-switch']({ dataset: { on: 'false' } }, ctx, 'click');

  assert.equal(main.disk.inappSyncEnabled, false);
  assert.equal(ipc._inappSyncEnabledFrom(main.disk), false, 'everything is off again');
  assert.equal(ctx.cloudIdentity.enabled, false, 'and the surface says so');
  assert.equal(ctx.cloudIdentityNotice.kind, 'success');
  assert.doesNotMatch(ctx.cloudIdentityNotice.text, /signed in|signing in/i, 'the off notice may not imply a session');
});

test('round trip: a REFUSED write leaves the setting untouched and says so — no optimistic flip', async () => {
  const main = fakeMainProcess({ aiEnabled: false, inappSyncEnabled: false });
  globalThis.window = {
    api: {
      settings: { patch: async () => ({ success: false, error: 'Settings file is corrupt.', code: 'BLOCKED' }) },
      v2: { identity: { describe: async () => ({ error: 'In-app sync is turned off on this Mac.', code: 'E_INAPP_SYNC_DISABLED' }) } },
    },
  };
  const ctx = { cloudIdentity: OFF_VM(), cloudIdentityBusy: false, cloudIdentityNotice: null, _render: () => {} };

  await accountActions['identity-sync-switch']({ dataset: { on: 'true' } }, ctx, 'click');

  assert.equal(main.disk.inappSyncEnabled, false, 'nothing was written');
  assert.equal(ipc._inappSyncEnabledFrom(main.disk), false);
  assert.equal(ctx.cloudIdentity.enabled, false, 'the toggle stays where it was');
  assert.equal(ctx.cloudIdentityNotice.kind, 'error');
  assert.equal(ctx.cloudIdentityNotice.code, 'BLOCKED', 'the typed code is shown, not swallowed');
});

test('round trip: a malformed data-on attribute falls to OFF, never to ON', async () => {
  // `data-on` is the only thing that decides the direction of the write. A
  // dataset that lost its value (a re-render mid-click, a future markup change)
  // must not be able to turn the feature ON by accident — the safe direction is
  // the one that stops exchanging data.
  const main = fakeMainProcess({ aiEnabled: false, inappSyncEnabled: true });
  globalThis.window = {
    api: {
      settings: { patch: main.patch },
      v2: { identity: { describe: async () => ({ error: 'off', code: 'E_INAPP_SYNC_DISABLED' }) } },
    },
  };
  for (const bad of [undefined, '', 'TRUE', '1', 'yes']) {
    const ctx = { cloudIdentity: vm(), cloudIdentityBusy: false, cloudIdentityNotice: null, _render: () => {} };
    // eslint-disable-next-line no-await-in-loop
    await accountActions['identity-sync-switch']({ dataset: { on: bad } }, ctx, 'click');
    assert.equal(main.disk.inappSyncEnabled, false, `data-on=${JSON.stringify(bad)} must not enable`);
    main.disk.inappSyncEnabled = true; // reset for the next shape
  }
});

test('round trip: the control ignores non-click events and refuses to run twice at once', async () => {
  const calls = [];
  globalThis.window = {
    api: {
      settings: { patch: async (p) => { calls.push(p); return { success: true, revision: 1 }; } },
      v2: { identity: { describe: async () => ({ ok: true, identity: { signedIn: false, config: { ok: true, reason: 'ok' }, wiring: {} } }) } },
    },
  };
  const ctx = { cloudIdentity: OFF_VM(), cloudIdentityBusy: false, cloudIdentityNotice: null, _render: () => {} };
  await accountActions['identity-sync-switch']({ dataset: { on: 'true' } }, ctx, 'input');
  assert.deepEqual(calls, [], 'a non-click event must not write settings');

  ctx.cloudIdentityBusy = 'signin';
  await accountActions['identity-sync-switch']({ dataset: { on: 'true' } }, ctx, 'click');
  assert.deepEqual(calls, [], 'a command already in flight owns the surface');
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. THE VIEW
// ═══════════════════════════════════════════════════════════════════════════

function switchTag(html) {
  const m = html.match(/<button[^>]*data-action="identity-sync-switch"[^>]*>/);
  return m ? m[0] : null;
}

test('view: the switched-OFF surface is no longer a dead end — it carries the control that turns it on', () => {
  const html = renderSettingsAccount({}, { cloudIdentity: OFF_VM() });
  const tag = switchTag(html);
  assert.ok(tag, 'the off state must render the enable control — this is the whole onboarding fix');
  assert.match(tag, /role="switch"/);
  assert.match(tag, /aria-checked="false"/, 'the control must show the state it is actually in');
  assert.match(tag, /data-on="true"/, 'and the click must request the OTHER state');
  // Everything the off branch already refused to show, it still refuses.
  assert.doesNotMatch(html, /data-action="identity-signin-submit"/);
  assert.doesNotMatch(html, /<input/);
  assert.match(html, /turned off/i);
});

test('view: the switched-ON surface keeps the control, so the kill switch is not a one-way door', () => {
  for (const [label, ctx] of [
    ['signed out', { cloudIdentity: vm() }],
    ['signed in, not established', { cloudIdentity: vm({ signedIn: true, email: 'a@b.test' }), cloudMemberships: [] }],
    ['established', {
      cloudIdentity: vm({ signedIn: true, email: 'a@b.test', established: true, orgId: 'org-1', installId: 'inst-1' }),
      cloudMemberships: [{ orgId: 'org-1', orgName: 'A Tenant', role: 'owner' }],
      cloudDevices: [],
    }],
  ]) {
    const html = renderSettingsAccount({}, ctx);
    const tag = switchTag(html);
    assert.ok(tag, `the '${label}' state must still expose the switch`);
    assert.match(tag, /aria-checked="true"/, `'${label}' shows the switch as on`);
    assert.match(tag, /data-on="false"/, `'${label}' offers to turn it off`);
  }
});

test('view: the copy is honest — it never promises a sign-in or a writer role', () => {
  const on = renderSettingsAccount({}, { cloudIdentity: vm() });
  const off = renderSettingsAccount({}, { cloudIdentity: OFF_VM() });
  for (const [label, html] of [['on', on], ['off', off]]) {
    assert.match(html, /does not sign you in/i, `${label}: the caveat must be stated, not implied`);
    assert.match(html, /does not make this Mac the device that publishes evidence/i, `${label}: the writer caveat`);
    // The two claims a switch like this most easily over-promises.
    assert.doesNotMatch(html, /starts syncing|will sync your|begins syncing/i, `${label}: no promise of an exchange`);
    assert.doesNotMatch(html, /signs you in|logs you in/i, `${label}: no promise of a session`);
  }
  // Product brand only — an org name is tenant data and never appears in source.
  assert.doesNotMatch(on + off, /Green Door/i);
});

test('view: the switch is a DELEGATED control — no inline handler, no form, no navigation', () => {
  const html = renderSettingsAccount({}, { cloudIdentity: OFF_VM() });
  const tag = switchTag(html);
  assert.doesNotMatch(tag, /\son[a-z]+=/i, 'no inline on* handler may appear on the control');
  assert.doesNotMatch(tag, /href=/, 'the control is not a link');
});

test('view: an unavailable build shows NO switch — the setting would change nothing there', () => {
  // `available:false` means this build has no cloud identity surface at all.
  // Offering a switch would be offering an action that cannot matter, which is
  // the exact class of dead control this screen may not have.
  const html = renderSettingsAccount({}, { cloudIdentity: vm({ available: false }) });
  assert.equal(switchTag(html), null);
  assert.match(html, /not available in this build/);
});

test('view: a FAILED identity read shows no switch — an unknown state may not be rendered as a known one', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: vm({ configKnown: false, loadError: { code: 'E_IDENTITY_FAILED', message: 'The identity operation failed.' } }),
  });
  assert.equal(switchTag(html), null, 'the switch state is unread here — a toggle would be inventing one');
  assert.match(html, /Could not read/i);
});

test('view: a refusal notice reaches the switched-off surface — it used to have nowhere to render', () => {
  // Before the control existed, the off branch returned a bare guided-empty and
  // dropped `cloudIdentityNotice` on the floor. A failed "turn it on" would then
  // have been completely silent.
  const html = renderSettingsAccount({}, {
    cloudIdentity: OFF_VM(),
    cloudIdentityNotice: { kind: 'error', text: 'Could not turn team sync on for this Mac.', code: 'BLOCKED' },
  });
  assert.match(html, /Could not turn team sync on/);
  assert.match(html, /BLOCKED/);
});

test('view: a hostile notice on the switched-off surface is ESCAPED', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: OFF_VM(),
    cloudIdentityNotice: { kind: 'error', text: '<img src=x onerror="alert(1)">', code: '<script>bad()</script>' },
  });
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>bad\(\)<\/script>/);
  assert.match(html, /&lt;img src=x/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. NO DEAD CONTROL
// ═══════════════════════════════════════════════════════════════════════════

test('wiring: every data-action the switched-off surface emits resolves in the MERGED settings map', () => {
  // The merged map is the object `registerActions` receives at boot
  // (screens/settings/index.js), so a name that resolves here is a name the
  // dispatcher can actually dispatch. Asserting against `accountActions` alone
  // would prove the handler exists without proving it is wired.
  const html = renderSettingsAccount({}, { cloudIdentity: OFF_VM() });
  const names = [...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(names.includes('identity-sync-switch'), 'the switch must be among them');
  for (const name of names) {
    assert.equal(
      typeof settingsHandlers.actions[name],
      'function',
      `'${name}' is rendered but not registered — that is a dead control`,
    );
  }
});

