'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// U1 (R8/R10/R11) — Settings › Account, the in-app CLOUD identity surface.
//
// The failure this whole unit exists to prevent is a surface that LOOKS wired
// and silently does nothing: missing identity is a typed SKIP in the sync
// driver, never a throw, so a renderer that swallows a refusal produces a Mac
// that syncs nothing and says nothing. Every test below is written against
// that: a refusal must be visible, a placeholder must be distinguishable from
// an answer, and a credential must never survive a render.
//
// Coverage:
//   · adapter — API absent vs. refusing vs. answering; token-free by
//     construction; refusals are typed values, never throws
//   · view — the six states: pre-fetch, unavailable, signed-out, no-membership
//     (bootstrap), multi-membership (chooser), established (populated fixture)
//   · view — the TYPED-REFUSAL state (E_ORG_BOOTSTRAP_FORBIDDEN) renders the
//     cloud's own refusal, with its code, and does not hide the form
//   · view — escaping of every user/server-derived string (email, org name,
//     device label, refusal message) and the no-credential-in-markup rule
//   · handlers — sign-in reads uncontrolled inputs and clears the password;
//     the writer designation goes through the identity channel and NEVER
//     through settings.patch; refusals become typed notices
//   · wiring — SECTIONS / SECTION_SEGMENTS / both SETTINGS_SECTIONS Sets /
//     ctxKeys / stateInit agree, and the topbar popover carries the entry point
// ─────────────────────────────────────────────────────────────────────────────

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
function readSource(rel) {
  return require('fs').readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', rel), 'utf8');
}

let renderSettingsAccount, accountActions, reloadIdentity, ORG_NAME_PLACEHOLDER;
let adapter;

test.before(async () => {
  const mod = await import(rendererUrl('screens/settings/account.js'));
  renderSettingsAccount = mod.renderSettingsAccount;
  accountActions = mod.accountActions;
  reloadIdentity = mod.reloadIdentity;
  ORG_NAME_PLACEHOLDER = mod.ORG_NAME_PLACEHOLDER;
  adapter = await import(rendererUrl('adapters/identity-adapter.js'));
});

afterEach(() => {
  delete globalThis.window;
  delete globalThis.document;
});

// ── Fixtures ────────────────────────────────────────────────────────────────

function signedOutVM(over = {}) {
  return {
    available: true,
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
    config: { ok: true, reason: 'ok', projectRef: 'zzfakestagingrefabcd' },
    wiring: { orgId: null, deviceId: null, installId: null, adminWriterDeviceId: null },
    schemaVersion: 1,
    ...over,
  };
}

// The POPULATED fixture (DESIGN-SPEC §6's mandatory-populated-fixture rule):
// a fully established, writer-holding Mac in a real org with a second device.
function establishedCtx(over = {}) {
  return {
    cloudIdentity: signedOutVM({
      signedIn: true,
      email: 'owner@greendoor.example',
      uid: '00000000-0000-4000-8000-00000000a11c',
      established: true,
      orgId: 'org-real-1',
      deviceRowId: 'dev-row-a',
      installId: 'install-a',
      deviceId: '0310b574-5fda-4f3c-8a89-eea34001ad8c',
      adminWriterDeviceId: '0310b574-5fda-4f3c-8a89-eea34001ad8c',
      isWriter: true,
      wiring: {
        orgId: 'org-real-1',
        deviceId: '0310b574-5fda-4f3c-8a89-eea34001ad8c',
        installId: 'install-a',
        adminWriterDeviceId: '0310b574-5fda-4f3c-8a89-eea34001ad8c',
      },
    }),
    cloudIdentityBusy: false,
    cloudIdentityNotice: null,
    cloudMemberships: [
      { orgId: 'org-real-1', orgName: 'Green Door Artists', orgSlug: 'green-door', role: 'owner', status: 'active', joinedAt: '2026-08-05T00:00:00Z' },
    ],
    cloudDevices: [
      { deviceRowId: 'dev-row-a', installId: 'install-a', deviceLabel: 'Alec’s MacBook', platform: 'darwin', lastSeenAt: null, revokedAt: null, isWriter: true },
      { deviceRowId: 'dev-row-b', installId: 'install-b', deviceLabel: 'Studio Mac mini', platform: 'darwin', lastSeenAt: null, revokedAt: null, isWriter: false },
    ],
    cloudOrgDraft: '',
    ...over,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. ADAPTER
// ═══════════════════════════════════════════════════════════════════════════

test('adapter: no identity API in the build → available:false, not a null hole', async () => {
  globalThis.window = { api: {} };
  const vm = await adapter.loadIdentityVM();
  assert.equal(vm.available, false);
  assert.equal(vm.signedIn, false);
  // Every field the view reads still exists, so the view can render an honest
  // "not in this build" state instead of throwing on an undefined.
  assert.equal(vm.config.ok, false);
  assert.deepEqual(Object.keys(vm.wiring).sort(), ['adminWriterDeviceId', 'deviceId', 'installId', 'orgId']);
  assert.equal(adapter.identityAvailable(), false);
});

test('adapter: a typed refusal from the main process becomes a VALUE, never a throw', async () => {
  globalThis.window = {
    api: {
      v2: { identity: {
        establish: async () => ({ error: 'this account may not create an organization', code: 'E_ORG_BOOTSTRAP_FORBIDDEN' }),
      } },
    },
  };
  const res = await adapter.establishIdentity({ orgName: 'Green Door Artists' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_ORG_BOOTSTRAP_FORBIDDEN');
  // FU-SY-6 VERIFICATION-ROUND GREEN-ASSERTION EDIT (renderer F1).
  //
  // This used to assert that the cloud's OWN message survived verbatim. The
  // campaign rule — the renderer never shows a raw service error — wins over
  // that pin, and it wins for a concrete reason: the message this adapter
  // receives is built by electron/identity/cloud-rpc.js, which used to splice a
  // 400-char slice of the PostgREST body into it. "Verbatim" therefore meant
  // "whatever PostgREST said", including schema names, constraint names and
  // function signatures.
  //
  // What must survive is the CODE — that is what the view branches on and what
  // makes a refusal diagnosable. The message is now canonical prose for that
  // code, so the assertion checks exactly that pair.
  assert.equal(res.message, 'This account is not allowed to create an organization.');
  assert.doesNotMatch(res.message, /may not create an organization/, 'the service string is gone');
});

test('adapter: a THROWN ipc error is also a typed value — a rejected invoke never escapes', async () => {
  globalThis.window = {
    api: { v2: { identity: { devices: async () => { throw Object.assign(new Error('boom'), { code: 'E_IDENTITY_NO_SESSION' }); } } } },
  };
  const res = await adapter.loadDevices();
  assert.equal(res.ok, false);
  assert.equal(res.code, 'E_IDENTITY_NO_SESSION');
  // Green-assertion edit, same rule (renderer F1): a THROWN error's message is
  // an internal string by definition — 'boom' here, a stack-bearing IPC error
  // in the field. The code survives; the prose is canonical.
  assert.equal(res.message, 'This Mac is not signed in to the cloud any more. Sign in again to continue.');
  assert.notEqual(res.message, 'boom', 'a thrown error message must not reach the renderer');
});

test('adapter: the identity VM is shaped BY NAME — an upstream token field can never ride along', async () => {
  globalThis.window = {
    api: {
      v2: { identity: {
        // A deliberately hostile upstream: the real main process is token-free
        // by construction, and this proves the renderer would still not carry
        // one if that ever regressed.
        describe: async () => ({
          ok: true,
          identity: {
            signedIn: true,
            email: 'a@b.c',
            access_token: 'SHOULD-NEVER-APPEAR',
            refresh_token: 'ALSO-NEVER',
            config: { ok: true, reason: 'ok', projectRef: 'p' },
            wiring: {},
          },
        }),
      } },
    },
  };
  const vm = await adapter.loadIdentityVM();
  const serialized = JSON.stringify(vm);
  assert.doesNotMatch(serialized, /SHOULD-NEVER-APPEAR/);
  assert.doesNotMatch(serialized, /ALSO-NEVER/);
  assert.ok(!('access_token' in vm));
  assert.ok(!('refresh_token' in vm));
  assert.equal(vm.email, 'a@b.c');
});

test('adapter: an empty membership list is [] — "belongs to no org" is an ANSWER, not a failure', async () => {
  globalThis.window = { api: { v2: { identity: { memberships: async () => ({ ok: true, memberships: [] }) } } } };
  const res = await adapter.loadMemberships();
  assert.equal(res.ok, true);
  assert.deepEqual(res.memberships, []);
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. VIEW — the states
// ═══════════════════════════════════════════════════════════════════════════

test('view: pre-fetch (no VM yet) renders a placeholder, never a fabricated signed-out form', () => {
  const html = renderSettingsAccount({}, {});
  assert.match(html, /cloud identity/i);
  assert.doesNotMatch(html, /data-action="identity-signin-submit"/);
});

test('view: available:false renders the honest not-in-this-build state with no controls', () => {
  const html = renderSettingsAccount({}, { cloudIdentity: { ...signedOutVM(), available: false } });
  assert.match(html, /Cloud sync is not available in this build/);
  assert.doesNotMatch(html, /data-action="identity-signin-submit"/);
  assert.doesNotMatch(html, /<input/);
});

// ── FU-SY-6 — THE MASTER SWITCH IS A THIRD STATE ────────────────────────────

test('adapter: the main process\'s disabled refusal becomes enabled:false, NOT available:false', async () => {
  globalThis.window = {
    api: {
      v2: { identity: {
        describe: async () => ({ error: 'In-app sync is turned off on this Mac.', code: 'E_INAPP_SYNC_DISABLED' }),
      } },
    },
  };
  const vm = await adapter.loadIdentityVM();
  assert.equal(vm.enabled, false, 'the switch is off');
  assert.equal(vm.available, true, 'the bridge is present — this is not a missing-build state');
  assert.equal(vm.disabledReason.code, 'E_INAPP_SYNC_DISABLED');
  assert.match(vm.disabledReason.message, /turned off/i);
  // The two states must not be conflatable in either direction.
  assert.equal(vm.loadError, undefined, 'a switched-off feature is not a load error');
  assert.equal(adapter.SYNC_DISABLED_CODE, 'E_INAPP_SYNC_DISABLED');
});

test('adapter: an ORDINARY refusal still reads as a loadError, with enabled untouched', async () => {
  globalThis.window = {
    api: { v2: { identity: { describe: async () => ({ error: 'nope', code: 'E_IDENTITY_FAILED' }) } } },
  };
  const vm = await adapter.loadIdentityVM();
  assert.equal(vm.loadError.code, 'E_IDENTITY_FAILED');
  assert.notEqual(vm.enabled, false, 'a generic failure must not masquerade as the switch being off');
});

test('view: enabled:false renders the honest "turned off" state — and NO sign-in controls', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: {
      ...signedOutVM(),
      available: true,
      enabled: false,
      disabledReason: { code: 'E_INAPP_SYNC_DISABLED', message: 'In-app sync is turned off on this Mac.' },
    },
  });
  assert.match(html, /In-app sync is turned off/);
  // The failure this branch exists to prevent: a sign-in form whose every
  // submission the main process refuses, teaching the owner their password is
  // wrong. No form, no inputs, no identity actions at all.
  assert.doesNotMatch(html, /data-action="identity-signin-submit"/);
  assert.doesNotMatch(html, /<input/);
  assert.doesNotMatch(html, /data-action="identity-bootstrap"/);
  assert.doesNotMatch(html, /data-action="identity-writer-toggle"/);
  // And it must NOT borrow the not-in-this-build copy, which would be a lie
  // about a setting the owner can change.
  assert.doesNotMatch(html, /not available in this build/);
});

test('adapter (F3): the project reference is DROPPED — the renderer holds no project identifier', async () => {
  globalThis.window = {
    api: { v2: { identity: {
      describe: async () => ({
        ok: true,
        identity: {
          signedIn: true,
          config: { ok: true, reason: 'ok', projectRef: 'zzfakestagingrefabcd' },
          wiring: {},
        },
      }),
    } } },
  };
  const vm = await adapter.loadIdentityVM();
  // `reason` stays — it is what lets the Account surface say WHY a config is
  // refused. The project reference is infrastructure the renderer has no use
  // for, and a value copied into a view model is one careless template away
  // from being rendered.
  assert.equal(vm.config.ok, true);
  assert.equal(vm.config.reason, 'ok');
  assert.ok(!('projectRef' in vm.config), 'projectRef must not survive into the VM');
  assert.doesNotMatch(JSON.stringify(vm), /zzfakestagingrefabcd/);
});

// ── FU-SY-6 verification round (renderer NV) — A FAILED READ IS ITS OWN STATE ──

test('adapter: a loadError state does NOT claim the configuration is missing', () => {
  // The misattribution: the loadError VM inherited
  // `config: { ok:false, reason:'missing' }` from the unavailable VM, and the
  // Account section renders that as "this installation has no usable cloud
  // configuration" — a specific, confident diagnosis of something the failed
  // call never read. `configKnown` is what separates "we asked and the answer
  // was no config" from "we never got an answer".
  const shaped = adapter.unavailableIdentityVM();
  assert.equal(shaped.configKnown, false, 'an unreachable bridge knows nothing about the config');
});

test('view: a loadError renders an honest could-not-read state, with the code and a live retry', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: {
      ...signedOutVM(),
      available: true,
      configKnown: false,
      loadError: { code: 'E_IDENTITY_FAILED', message: 'The identity operation failed.' },
    },
  });
  assert.match(html, /Could not read this Mac’s cloud identity/);
  assert.match(html, /E_IDENTITY_FAILED/, 'the code must be shown — it is what makes this diagnosable');
  // The two untruths this branch replaces.
  assert.doesNotMatch(html, /no usable cloud configuration/, 'a failed read is not a config verdict');
  assert.doesNotMatch(html, /data-action="identity-signin-submit"/, 'no form that could not have worked');
  // The retry must be an action that actually exists in the registered map.
  assert.match(html, /data-action="identity-refresh"/);
  assert.equal(typeof accountActions['identity-refresh'], 'function', 'the retry CTA must not be a dead control');
});

test('view: a REAL config refusal still renders its banner — the guard is not a blanket mute', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: { ...signedOutVM(), configKnown: true, config: { ok: false, reason: 'malformed' } },
  });
  assert.match(html, /no usable cloud configuration/);
  assert.match(html, /malformed/, 'the config authority\'s own token is still named');
});

test('view: enabled:false and available:false stay DIFFERENT states', () => {
  const off = renderSettingsAccount({}, {
    cloudIdentity: { ...signedOutVM(), available: true, enabled: false },
  });
  const absent = renderSettingsAccount({}, {
    cloudIdentity: { ...signedOutVM(), available: false },
  });
  assert.notEqual(off, absent);
  assert.match(off, /turned off/i);
  assert.match(absent, /not available in this build/);
});

test('view: SIGNED-OUT state renders the sign-in form and nothing that presumes an account', () => {
  const html = renderSettingsAccount({}, { cloudIdentity: signedOutVM(), cloudIdentityBusy: false });
  assert.match(html, /id="set-account-email"/);
  assert.match(html, /id="set-account-password"/);
  assert.match(html, /type="password"/);
  assert.match(html, /data-action="identity-signin-submit"/);
  // No org chooser, no device roster, no sign-out — none of them mean anything
  // yet, and rendering a disabled one would be a dead control.
  assert.doesNotMatch(html, /data-action="identity-org-choose"/);
  assert.doesNotMatch(html, /data-action="identity-writer-toggle"/);
  assert.doesNotMatch(html, /data-action="identity-signout"/);
});

test('view: the password input carries NO value attribute — a credential never survives a render', () => {
  const html = renderSettingsAccount({}, { cloudIdentity: signedOutVM() });
  const pwTag = html.match(/<input id="set-account-password"[^>]*>/);
  assert.ok(pwTag, 'the password input renders');
  assert.doesNotMatch(pwTag[0], /\svalue=/, 'the password field is uncontrolled — no value is ever emitted');
  assert.match(pwTag[0], /autocomplete="current-password"/);
});

test('view: encryption unavailable and a refusing config are BOTH stated, with the config reason named', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({
      encryptionAvailable: false,
      config: { ok: false, reason: 'missing', projectRef: null },
    }),
  });
  assert.match(html, /needs OS-backed encryption/);
  assert.match(html, /no usable cloud configuration/);
  assert.match(html, /missing/, 'the config authority’s own typed reason is shown, not paraphrased');
  // The form still renders, but cannot be submitted into a refusing config.
  const btn = html.match(/<button[^>]*data-action="identity-signin-submit"[^>]*>/);
  assert.ok(btn && /disabled/.test(btn[0]), 'sign-in is disabled while a structural blocker stands');
});

test('view: NO MEMBERSHIP → the bootstrap form, typed name reflected + escaped, create never dead', () => {
  const withDraft = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'owner@example.com' }),
    cloudMemberships: [],
    cloudOrgDraft: 'Northline "Records"',
  });
  assert.match(withDraft, /data-action="identity-bootstrap"/);
  assert.match(withDraft, /value="Northline &quot;Records&quot;"/, 'the typed name is reflected, escaped');
  const enabled = withDraft.match(/<button[^>]*data-action="identity-bootstrap"[^>]*>/);
  assert.ok(enabled && !/disabled/.test(enabled[0]), 'a typed name enables Create');

  // LIVE-DEFECT PIN. Create must NOT be disabled on a blank draft. The name
  // input records keystrokes WITHOUT re-rendering (uncontrolled caret), so a
  // draft-derived `disabled` is painted once and never lifted — on the first
  // real install the owner typed a name and the button stayed dead forever.
  // Blankness is refused in the HANDLER, where it can still be observed.
  const blank = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'owner@example.com' }),
    cloudMemberships: [],
    cloudOrgDraft: '   ',
  });
  const stillLive = blank.match(/<button[^>]*data-action="identity-bootstrap"[^>]*>/);
  assert.ok(stillLive && !/disabled/.test(stillLive[0]), 'a blank draft must not deaden the control');

  // The field is a PLACEHOLDER, never a pre-filled tenant name: an org name one
  // Enter away from creating a REAL organization must be something the user
  // typed, not something this build guessed.
  const pristine = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'owner@example.com' }),
    cloudMemberships: [],
    cloudOrgDraft: '',
  });
  const nameInput = pristine.match(/<input id="set-account-org-name"[\s\S]*?\/>/);
  assert.ok(nameInput, 'the org-name input renders');
  assert.match(nameInput[0], new RegExp(`placeholder="${ORG_NAME_PLACEHOLDER}"`));
  assert.match(nameInput[0], /value=""/, 'nothing is pre-filled into the name field');
});

test('view: MULTIPLE MEMBERSHIPS → a chooser, never a guess (R11)', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'owner@example.com' }),
    cloudMemberships: [
      { orgId: 'org-proof', orgName: 'Two-Instance Proof Org', role: 'owner', status: 'active', joinedAt: null },
      { orgId: 'org-real-1', orgName: 'Green Door Artists', role: 'owner', status: 'active', joinedAt: null },
    ],
  });
  assert.match(html, /Two-Instance Proof Org/);
  assert.match(html, /Green Door Artists/);
  assert.equal((html.match(/data-action="identity-org-choose"/g) || []).length, 2);
  assert.match(html, /data-org-id="org-proof"/);
  assert.match(html, /data-org-id="org-real-1"/);
  // The PLAIN bootstrap action is still absent: reaching the ordinary
  // create-my-first-org path from an account that already belongs somewhere is
  // exactly the silent-wrong-tenant bind the chooser exists to prevent.
  assert.doesNotMatch(html, /data-action="identity-bootstrap"/);
  // But the deliberate second-org intent IS offered, as a clearly secondary
  // affordance — an owner who genuinely runs two tenants must not have to sign
  // out of the app to make the second one. It carries its OWN action so the
  // handler can mark the intent explicitly on the wire.
  assert.match(html, /data-action="identity-bootstrap-new"/);
  assert.match(html, /Create a new organization instead/);
  // Secondary, not primary: the existing memberships remain the emphasized path.
  const newBtn = html.match(/<button[^>]*data-action="identity-bootstrap-new"[^>]*>/);
  assert.ok(newBtn && !/primary/.test(newBtn[0]), 'the second-org button is not the primary control');
  assert.match(html, /more than one organization/);
});

test('view: the second-org form reflects the typed name ESCAPED, and is never a dead control', () => {
  const memberships = [
    { orgId: 'org-real-1', orgName: '<img src=x onerror=alert(1)>', role: 'owner', status: 'active', joinedAt: null },
  ];
  const typed = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'owner@example.com' }),
    cloudMemberships: memberships,
    cloudOrgDraft: 'Northline "Records"',
  });
  // The membership name is server-derived and is escaped, never live markup.
  assert.doesNotMatch(typed, /<img src=x/);
  assert.match(typed, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(typed, /value="Northline &quot;Records&quot;"/, 'the typed name is reflected, escaped');
  const enabled = typed.match(/<button[^>]*data-action="identity-bootstrap-new"[^>]*>/);
  assert.ok(enabled && !/disabled/.test(enabled[0]), 'a typed name enables the second-org create');

  // Same live-defect pin as the first-org variant: the caret rule forbids a
  // re-render on keystroke, so a blank-draft `disabled` would never lift.
  const blank = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'owner@example.com' }),
    cloudMemberships: memberships,
    cloudOrgDraft: '   ',
  });
  const stillLive = blank.match(/<button[^>]*data-action="identity-bootstrap-new"[^>]*>/);
  assert.ok(stillLive && !/disabled/.test(stillLive[0]), 'a blank draft must not deaden the control');
});

// The other half of the new contract: with the attribute gone, the HANDLER is
// the only thing standing between a blank draft and the channel — and it must
// SAY something, not return silently, or the button is dead by another route.
test('handlers: a blank FIRST-org name is refused locally with a visible notice, and never reaches the channel', async () => {
  const calls = installIdentityApi({
    describe: async () => ({ ok: true, identity: signedOutVM({ signedIn: true, email: 'a@b.c' }) }),
  });
  let renders = 0;
  const ctx = { cloudOrgDraft: '   ', _render: () => { renders += 1; } };
  await accountActions['identity-bootstrap'](null, ctx, 'click');
  assert.equal(ctx.cloudIdentityNotice.kind, 'error');
  assert.match(ctx.cloudIdentityNotice.text, /Enter a name/);
  assert.ok(renders > 0, 'the refusal is painted — a silent return would be indistinguishable from a dead button');
  assert.equal(calls.filter((c) => c.name === 'establish').length, 0);
});

test('view: an ALREADY-BOOTSTRAPPED refusal is stated with its code, second-org form intact', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'owner@example.com' }),
    cloudMemberships: [
      { orgId: 'org-real-1', orgName: 'Green Door Artists', role: 'owner', status: 'active', joinedAt: null },
    ],
    cloudOrgDraft: 'Second Tenant',
    cloudIdentityNotice: {
      kind: 'error',
      code: 'E_ORG_ALREADY_BOOTSTRAPPED',
      text: 'This account already belongs to an organization.',
    },
  });
  assert.match(html, /already belongs to an organization/);
  assert.match(html, /E_ORG_ALREADY_BOOTSTRAPPED/);
  assert.match(html, /already created an organization/, 'the explanatory note fires for this code');
  // The refusal does not remove the form: it is a fact about the account, and a
  // retry after the cloud's answer changes must be possible in place.
  assert.match(html, /data-action="identity-bootstrap-new"/);
});

test('view: TYPED-REFUSAL state — a bootstrap the cloud forbade is stated verbatim, with its code, form intact', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'stranger@example.com' }),
    cloudMemberships: [],
    cloudOrgDraft: 'Green Door Artists',
    cloudIdentityNotice: {
      kind: 'error',
      code: 'E_ORG_BOOTSTRAP_FORBIDDEN',
      text: 'E_ORG_BOOTSTRAP_FORBIDDEN: this account is not permitted to create an organization',
    },
  });
  // The cloud's own message AND its machine code both survive to the screen.
  assert.match(html, /not permitted to create an organization/);
  assert.match(html, /E_ORG_BOOTSTRAP_FORBIDDEN/);
  assert.match(html, /reset-banner error/);
  // The explanatory note fires for this code specifically.
  assert.match(html, /Ask an owner to add it/);
  // The form is NOT removed: the refusal is a fact about the account, and an
  // owner who fixes the allowlist must be able to retry in place.
  assert.match(html, /data-action="identity-bootstrap"/);
  // A refusal is dismissible, and dismissing it is the only thing that button
  // does — it never pretends to retry.
  assert.match(html, /data-action="identity-notice-dismiss"/);
});

test('view: ESTABLISHED populated fixture — identity summary, device roster, writer designation', () => {
  const html = renderSettingsAccount({}, establishedCtx());
  // Identity summary: the account, the ORG AS TENANT DATA, the device, the role.
  assert.match(html, /owner@greendoor\.example/);
  assert.match(html, /Green Door Artists/);
  // 2026-09-25 optimize-16 w1ai-b (1.6 Team hierarchy): "This Mac" is the
  // roster's label plus the short device id, in the UI face; the full UUID
  // and the install id are no longer two mono rows (the install id stays a
  // tooltip on the device row).
  assert.match(html, /Alec’s MacBook · id 0310b574/);
  assert.doesNotMatch(html, /0310b574-5fda-4f3c-8a89-eea34001ad8c/);
  assert.match(html, /title="Install install-a"/);
  assert.doesNotMatch(html, /class="mono/);
  assert.match(html, /Evidence writer/);
  assert.match(html, /data-action="identity-signout"/);
  // Device roster: both rows, this Mac marked, one writer toggle per device.
  assert.match(html, /Studio Mac mini/);
  assert.match(html, /This Mac/);
  assert.equal((html.match(/data-action="identity-writer-toggle"/g) || []).length, 2);
  // The toggle's data-on is the value the CLICK requests, i.e. the inverse of
  // the current state — the writer's control asks to turn OFF, the other to
  // turn ON. A toggle that requested its own current state would be a control
  // that does nothing.
  assert.match(html, /data-device-row-id="dev-row-a" data-on="false"/);
  assert.match(html, /data-device-row-id="dev-row-b" data-on="true"/);
  // No bootstrap/chooser once established.
  assert.doesNotMatch(html, /data-action="identity-bootstrap"/);
  assert.doesNotMatch(html, /data-action="identity-org-choose"/);
});

test('view: a non-writer Mac says PULL ONLY — the local role is never overstated', () => {
  const ctx = establishedCtx();
  ctx.cloudIdentity = { ...ctx.cloudIdentity, isWriter: false, adminWriterDeviceId: null };
  ctx.cloudDevices = ctx.cloudDevices.map((d) => ({ ...d, isWriter: d.deviceRowId === 'dev-row-b' }));
  const html = renderSettingsAccount({}, ctx);
  assert.match(html, /Pull only/);
  assert.match(html, /data-device-row-id="dev-row-a" data-on="true"/, 'this Mac can ask to become the writer');
});

// ── THE DEVICE ROSTER'S SCOPE (defect 4, the Account half) ──────────────────
//
// 0003's `devices_select_member` is
//   is_entitled(org_id) AND (user_id = auth.uid() OR is_org_admin(org_id))
// so a manager or viewer reads ONLY her own device rows. This section renders
// that list under the heading "Devices" with the sentence "Exactly one device
// publishes evidence for the organization", and — before the fix — said "the
// cloud reports no devices for this organization" when it was empty. Both are
// statements about rows the cloud never sent to this caller.
//
// The three states below are the whole of the honesty rule: SAY IT (self-scoped
// view), DON'T SAY IT (an owner/admin really does see the org), and ADMIT THE
// GAP (the role could not be read, so neither claim is available). Each is
// asserted positively AND against the other two strings, so collapsing the
// three-valued `_rosterIsOrgWide` into a boolean fails here rather than shipping
// a confident sentence about rows nobody read.

// Distinctive fragments of the two notes. Matched as substrings rather than
// whole-string equality so the copy can be improved without breaking the pin;
// what must not change is WHICH claim each state makes.
const SELF_SCOPED_FRAGMENT = /only to an owner or admin, so this list is your own Macs/;
const SCOPE_UNKNOWN_FRAGMENT = /could not read its own role in the organization/;

test('view: a SELF-SCOPED roster says so — the list is this account\'s Macs, not the org\'s', () => {
  const ctx = establishedCtx();
  // A manager. Every row she got back is her own, which is exactly what makes
  // the roster indistinguishable from a complete one without the role.
  ctx.cloudMemberships = [{ orgId: 'org-real-1', orgName: 'Green Door Artists', role: 'manager', status: 'active', joinedAt: null }];
  ctx.cloudDevices = [
    { deviceRowId: 'dev-row-a', userId: ctx.cloudIdentity.uid, installId: 'install-a', deviceLabel: 'Zoe’s MacBook', platform: 'darwin', lastSeenAt: null, revokedAt: null, isWriter: false },
  ];
  const html = renderSettingsAccount({}, ctx);

  assert.match(html, SELF_SCOPED_FRAGMENT, 'a partial roster is presented as if it were the organization’s');
  assert.match(html, /may have others — including the one that publishes evidence/, 'the consequence of the gap is not stated');
  assert.doesNotMatch(html, SCOPE_UNKNOWN_FRAGMENT, 'the scope IS known here — it is self');

  // The empty case is where the old copy was flatly false, so it is pinned
  // separately: no rows plus no org-wide sight is "no devices for this ACCOUNT".
  const empty = { ...ctx, cloudDevices: [] };
  const emptyHtml = renderSettingsAccount({}, empty);
  assert.match(emptyHtml, /no devices for this account/);
  assert.doesNotMatch(emptyHtml, /no devices for this organization/, 'an unseeable roster was reported as an empty one');
  assert.match(emptyHtml, SELF_SCOPED_FRAGMENT, 'the empty state drops the scope note');
});

test('view: an OWNER/ADMIN roster is org-wide, and the honesty note must not appear', () => {
  for (const role of ['owner', 'admin']) {
    const ctx = establishedCtx();
    ctx.cloudMemberships = [{ orgId: 'org-real-1', orgName: 'Green Door Artists', role, status: 'active', joinedAt: null }];
    const html = renderSettingsAccount({}, ctx);
    assert.doesNotMatch(html, SELF_SCOPED_FRAGMENT, `a ${role}'s roster IS org-wide; the caveat is noise`);
    assert.doesNotMatch(html, SCOPE_UNKNOWN_FRAGMENT, `a ${role}'s scope is known`);
    // …and the org-wide sentence stays sayable, which is the half a
    // fix-everything-with-a-caveat change would quietly destroy.
    assert.match(html, /Exactly one device publishes evidence for the organization/);

    const emptyHtml = renderSettingsAccount({}, { ...ctx, cloudDevices: [] });
    assert.match(emptyHtml, /no devices for this organization/, `a ${role} may state the org-wide fact`);
    assert.doesNotMatch(emptyHtml, SELF_SCOPED_FRAGMENT);
  }

  // Direct proof outranks the role: a row owned by SOMEBODY ELSE can only have
  // been returned by 0003's policy to an owner or admin, so the roster is
  // org-wide even when the membership read says "manager".
  const proven = establishedCtx();
  proven.cloudMemberships = [{ orgId: 'org-real-1', orgName: 'Green Door Artists', role: 'manager', status: 'active', joinedAt: null }];
  proven.cloudDevices = [
    { deviceRowId: 'dev-row-a', userId: proven.cloudIdentity.uid, installId: 'install-a', deviceLabel: 'Mine', platform: 'darwin', lastSeenAt: null, revokedAt: null, isWriter: true },
    { deviceRowId: 'dev-row-b', userId: 'somebody-else-9', installId: 'install-b', deviceLabel: 'Theirs', platform: 'darwin', lastSeenAt: null, revokedAt: null, isWriter: false },
  ];
  const provenHtml = renderSettingsAccount({}, proven);
  assert.doesNotMatch(provenHtml, SELF_SCOPED_FRAGMENT, 'a foreign device row is proof of org-wide sight');
  assert.doesNotMatch(provenHtml, SCOPE_UNKNOWN_FRAGMENT);
});

test('view: an INDETERMINATE scope claims neither — it says the role could not be read', () => {
  // `reloadIdentity` sets cloudMemberships to null when the memberships read
  // refuses, and the roster read can still succeed: a real, reachable state, not
  // a contrived one.
  const unread = establishedCtx();
  unread.cloudMemberships = null;
  const unreadHtml = renderSettingsAccount({}, unread);
  assert.match(unreadHtml, SCOPE_UNKNOWN_FRAGMENT, 'an unread role was resolved into one of the two claims');
  assert.doesNotMatch(unreadHtml, SELF_SCOPED_FRAGMENT, 'unknown is not the same statement as self-scoped');

  // The other way the role goes unread: a membership row for THIS org whose
  // role field is empty. It must land on the same admission.
  //
  // GW-3 NARROWED THIS SET, and narrowing it made it MORE precise rather than
  // less. Two of the three cases this loop used to carry — an empty list, and a
  // list naming only some OTHER org — are not "the role could not be read" at
  // all: the cloud answered, and its answer was that this account is not a
  // member of the org this Mac is bound to. That is a strictly more specific
  // fact with a different remedy, and it now has its own state and its own
  // tests below. Leaving them here would have been the conflation the GUI
  // walkthrough caught in the live app.
  for (const memberships of [
    [{ orgId: 'org-real-1', orgName: 'Green Door Artists', role: '', status: 'active', joinedAt: null }],
  ]) {
    const ctx = establishedCtx();
    ctx.cloudMemberships = memberships;
    const html = renderSettingsAccount({}, ctx);
    assert.match(html, SCOPE_UNKNOWN_FRAGMENT, `memberships=${JSON.stringify(memberships)} did not admit the gap`);
    assert.doesNotMatch(html, SELF_SCOPED_FRAGMENT);
    // The org-wide empty sentence is unavailable too — "unknown" may not borrow
    // the owner's claim any more than it may borrow the manager's.
    const emptyHtml = renderSettingsAccount({}, { ...ctx, cloudDevices: [] });
    assert.match(emptyHtml, /no devices for this account/);
    assert.doesNotMatch(emptyHtml, /no devices for this organization/);
  }
});

// ── GW-3: THE MEMBERSHIP THIS MAC IS BOUND TO IS GONE ──────────────────────
//
// Live evidence (tests/gui-team-walkthrough.cjs, step 8, 2026-08-10): after an
// owner removed a teammate, her Account section rendered
//   "Cloud account · Connected", "Organization  4dc9d674-…" (the raw uuid,
//   because the org NAME travels with the membership that is gone),
//   "Evidence role  Pull only", and "The cloud reports no devices for this
//   account."
// Nothing on the screen said she had been removed. "Connected" is a claim about
// the ORGANIZATION and the organization had ejected her.
//
// The evidence was already on the client: `identity:memberships` is filtered
// `status=eq.active AND revoked_at IS NULL` server-side, so it answered OK with
// a list that did not contain the bound `orgId`.
const ACCESS_REMOVED_FRAGMENT = /no longer lists for this account/;

test('GW-3 view: a bound org the cloud no longer lists is reported as removed access, not as "Connected"', () => {
  for (const memberships of [
    [],
    [{ orgId: 'some-other-org', orgName: 'Elsewhere', role: 'owner', status: 'active', joinedAt: null }],
  ]) {
    const ctx = establishedCtx();
    ctx.cloudMemberships = memberships;
    const html = renderSettingsAccount({}, ctx);
    assert.match(html, ACCESS_REMOVED_FRAGMENT, `memberships=${JSON.stringify(memberships)}: the removal is not stated`);
    assert.match(html, /Access removed/, 'the section note still reads as a healthy connection');
    assert.doesNotMatch(html, />Connected</, '"Connected" may not survive a withdrawn membership');
    // The roster sentence that used to stand in for the truth is gone: an empty
    // roster is a CONSEQUENCE of the removal, not a fact worth reporting on its
    // own, and reporting it instead is what made the screen unreadable.
    assert.doesNotMatch(html, /no devices for this account/, 'the empty-roster line must not replace the real reason');
    assert.doesNotMatch(html, SCOPE_UNKNOWN_FRAGMENT, 'this is not an unread role — the cloud answered');
    // …and the one action that can change the answer is still offered.
    assert.match(html, /data-action="identity-refresh"/);
  }
});

test('GW-3 view: an UNREAD membership list is never reported as a removal', () => {
  // The asymmetry the 1.0.2 diagnosis exists to protect: a client that mapped
  // an unanswered membership query onto revocation told people they had been
  // removed when the network had blinked.
  const ctx = establishedCtx();
  ctx.cloudMemberships = null;
  const html = renderSettingsAccount({}, ctx);
  assert.doesNotMatch(html, ACCESS_REMOVED_FRAGMENT, 'a read that never came back is not evidence of removal');
  assert.doesNotMatch(html, /Access removed/);
  assert.match(html, SCOPE_UNKNOWN_FRAGMENT, 'the honest state for an unread role is still the unread one');
});

test('GW-3 view: a live membership is untouched — the fix cannot fire on a healthy Mac', () => {
  const html = renderSettingsAccount({}, establishedCtx());
  assert.doesNotMatch(html, ACCESS_REMOVED_FRAGMENT);
  assert.doesNotMatch(html, /Access removed/);
  assert.match(html, />Connected</, 'a real membership still reads as Connected');
  assert.match(html, /Green Door Artists/);
});

test('view: EVERY user/server-derived string is escaped — email, org name, device label, refusal message', () => {
  const xss = '<img src=x onerror=alert(1)>';
  const ctx = establishedCtx();
  ctx.cloudIdentity = { ...ctx.cloudIdentity, email: xss };
  ctx.cloudMemberships = [{ orgId: 'org-real-1', orgName: '<script>alert(2)</script>', role: '<b>owner</b>', status: 'active', joinedAt: null }];
  ctx.cloudDevices = [{ ...ctx.cloudDevices[0], deviceLabel: xss, platform: '<i>darwin</i>' }];
  ctx.cloudIdentityNotice = { kind: 'error', code: '<script>alert(3)</script>', text: xss };
  const html = renderSettingsAccount({}, ctx);

  assert.doesNotMatch(html, /<img src=x onerror=/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<b>owner<\/b>/);
  assert.doesNotMatch(html, /<i>darwin<\/i>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert/);

  // No inline on* handler survives on any real tag declaration.
  const tagDecls = (html.match(/<[a-zA-Z][^>]*>/g) || [])
    .map((t) => t.replace(/"[^"]*"/g, '""').replace(/'[^']*'/g, "''"))
    .join('\n');
  assert.doesNotMatch(tagDecls, /\son\w+\s*=/);
});

test('view: brand law — the product names itself; NO tenant name is written into this tree', () => {
  const src = readSource('screens/settings/account.js');
  const adapterSrc = readSource('adapters/identity-adapter.js');
  const html = renderSettingsAccount({}, { cloudIdentity: signedOutVM() });
  assert.match(html, /Fanmetrics cloud account/, 'the product names itself');
  // No tenant brand string anywhere in this unit's renderer sources. A tenant
  // name reaches the screen only as data the cloud returned or the owner typed
  // — proven by the established fixture above, which renders one from its VM.
  assert.doesNotMatch(src, /Green Door/);
  assert.doesNotMatch(adapterSrc, /Green Door/);
  assert.doesNotMatch(html, /Green Door/, 'and none appears on a signed-out surface');
});

test('view: a legacy pairing record offers its own removal, and only when one exists', () => {
  const without = renderSettingsAccount({}, establishedCtx());
  assert.doesNotMatch(without, /data-action="identity-legacy-clear"/);

  const ctx = establishedCtx();
  ctx.cloudIdentity = { ...ctx.cloudIdentity, legacySessionPresent: true };
  const withLegacy = renderSettingsAccount({}, ctx);
  assert.match(withLegacy, /data-action="identity-legacy-clear"/);
  assert.match(withLegacy, /superseded pairing record/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

// Minimal DOM stand-in for the two uncontrolled sign-in inputs.
function installSignInDom({ email = '', password = '' } = {}) {
  const els = {
    'set-account-email': { value: email },
    'set-account-password': { value: password },
  };
  globalThis.document = { getElementById: (id) => els[id] || null };
  return els;
}

function installIdentityApi(overrides = {}) {
  const calls = [];
  const record = (name, fn) => async (...args) => { calls.push({ name, args }); return fn ? fn(...args) : { ok: true }; };
  globalThis.window = {
    api: {
      // A settings.patch that FAILS LOUDLY if anything reaches for it: the
      // install id and the writer designation are deliberately absent from
      // ALLOWED_SETTINGS_KEYS, and that absence is a privilege boundary.
      settings: { patch: async () => { throw new Error('settings.patch must never be used by the Account section'); } },
      // FU-SY-6 verification round — NESTED UNDER `v2`, because that is where
      // electron/preload.js actually exposes it (:736 opens `v2: {`, :800
      // declares `identity`). This harness previously stubbed it at the top
      // level, the adapter read it from the top level, and the two agreed with
      // each other and with nothing else: every one of the nine channels was
      // unreachable in the real app and no test could see it. A stub that does
      // not mirror the preload is a specification of the wrong thing.
      v2: { identity: {
        describe: record('describe', overrides.describe || (async () => ({ ok: true, identity: signedOutVM() }))),
        signIn: record('signIn', overrides.signIn || (async () => ({ ok: true, identity: signedOutVM({ signedIn: true }) }))),
        signOut: record('signOut', overrides.signOut || (async () => ({ ok: true, identity: signedOutVM() }))),
        memberships: record('memberships', overrides.memberships || (async () => ({ ok: true, memberships: [] }))),
        establish: record('establish', overrides.establish || (async () => ({ ok: true, changed: true, reason: 'bootstrapped' }))),
        devices: record('devices', overrides.devices || (async () => ({ ok: true, devices: [] }))),
        writerSet: record('writerSet', overrides.writerSet || (async () => ({ ok: true, changed: true, isWriter: true }))),
        writerRefresh: record('writerRefresh', overrides.writerRefresh || (async () => ({ ok: true, changed: false, isWriter: false }))),
        migrate: record('migrate', overrides.migrate || (async () => ({ ok: true, legacyPresent: true, legacyDeleted: true, verified: true, reason: null }))),
      } },
    },
  };
  return calls;
}

test('handlers: sign-in with an empty field refuses locally and never calls the channel', async () => {
  const calls = installIdentityApi();
  installSignInDom({ email: 'owner@example.com', password: '' });
  const ctx = { _render: () => {} };
  await accountActions['identity-signin-submit'](null, ctx, 'click');
  assert.equal(calls.length, 0, 'nothing is sent until both fields are present');
  assert.equal(ctx.cloudIdentityNotice.kind, 'error');
  assert.match(ctx.cloudIdentityNotice.text, /email and password/);
});

test('handlers: sign-in passes the credential straight through, then CLEARS the field', async () => {
  const calls = installIdentityApi();
  const els = installSignInDom({ email: '  owner@example.com  ', password: 'hunter2' });
  const ctx = { _render: () => {} };
  await accountActions['identity-signin-submit'](null, ctx, 'click');

  const signIn = calls.find((c) => c.name === 'signIn');
  assert.ok(signIn, 'the sanctioned channel was called');
  assert.deepEqual(signIn.args[0], { email: 'owner@example.com', password: 'hunter2' }, 'email trimmed, password verbatim');
  assert.equal(els['set-account-password'].value, '', 'the password is cleared from the DOM');
  // It was never in app state either — the only copy that existed was the one
  // just cleared.
  assert.doesNotMatch(JSON.stringify(ctx), /hunter2/);
  assert.equal(ctx.cloudIdentityBusy, false, 'the busy flag is always released');
});

test('handlers: a failed sign-in becomes a TYPED notice, and the field is still cleared', async () => {
  installIdentityApi({ signIn: async () => ({ error: 'Invalid login credentials', code: 'E_TEAM_AUTH_FAILED' }) });
  const els = installSignInDom({ email: 'owner@example.com', password: 'wrong' });
  const ctx = { _render: () => {} };
  await accountActions['identity-signin-submit'](null, ctx, 'click');
  assert.equal(ctx.cloudIdentityNotice.kind, 'error');
  assert.equal(ctx.cloudIdentityNotice.code, 'E_TEAM_AUTH_FAILED');
  assert.match(ctx.cloudIdentityNotice.text, /Invalid login credentials/);
  assert.equal(els['set-account-password'].value, '');
});

test('handlers: bootstrap sends the TYPED name; a forbidden refusal surfaces its code intact', async () => {
  const calls = installIdentityApi({
    establish: async () => ({ error: 'E_ORG_BOOTSTRAP_FORBIDDEN: not allowlisted', code: 'E_ORG_BOOTSTRAP_FORBIDDEN' }),
    describe: async () => ({ ok: true, identity: signedOutVM({ signedIn: true, email: 'a@b.c' }) }),
  });
  const ctx = { cloudOrgDraft: '  Green Door Artists  ', _render: () => {} };
  await accountActions['identity-bootstrap'](null, ctx, 'click');

  const establish = calls.find((c) => c.name === 'establish');
  assert.deepEqual(establish.args[0], { orgName: 'Green Door Artists' }, 'trimmed, and no orgId is invented');
  assert.equal(ctx.cloudIdentityNotice.code, 'E_ORG_BOOTSTRAP_FORBIDDEN');
  // Green-assertion edit, same rule (renderer F1). The refusal's CODE reaches
  // the notice intact — asserted above, and it is what the view's explanatory
  // branch keys on — while the service detail ("not allowlisted") does not.
  assert.equal(ctx.cloudIdentityNotice.text, 'This account is not allowed to create an organization.');
  assert.doesNotMatch(ctx.cloudIdentityNotice.text, /not allowlisted/, 'the service detail is stripped');
});

test('handlers: the second-org bootstrap marks the intent EXPLICITLY on the wire', async () => {
  const calls = installIdentityApi({
    describe: async () => ({ ok: true, identity: signedOutVM({ signedIn: true, email: 'a@b.c' }) }),
  });
  const ctx = { cloudOrgDraft: '  Second Tenant  ', _render: () => {} };
  await accountActions['identity-bootstrap-new'](null, ctx, 'click');

  const establish = calls.find((c) => c.name === 'establish');
  // `createNew: true` is what lets the cloud REFUSE a second org instead of
  // silently re-pinning the existing membership. It is a strict boolean, and no
  // orgId is invented from the memberships already on screen.
  assert.deepEqual(establish.args[0], { orgName: 'Second Tenant', createNew: true });
  assert.equal(ctx.cloudIdentityNotice.kind, 'success');
});

test('handlers: a second-org refusal surfaces E_ORG_ALREADY_BOOTSTRAPPED intact', async () => {
  installIdentityApi({
    establish: async () => ({ error: 'E_ORG_ALREADY_BOOTSTRAPPED: org 0310b574 exists', code: 'E_ORG_ALREADY_BOOTSTRAPPED' }),
    describe: async () => ({ ok: true, identity: signedOutVM({ signedIn: true, email: 'a@b.c' }) }),
  });
  const ctx = { cloudOrgDraft: 'Second Tenant', _render: () => {} };
  await accountActions['identity-bootstrap-new'](null, ctx, 'click');
  assert.equal(ctx.cloudIdentityNotice.code, 'E_ORG_ALREADY_BOOTSTRAPPED');
  assert.equal(ctx.cloudIdentityNotice.text, 'This account already belongs to an organization.');
  assert.doesNotMatch(ctx.cloudIdentityNotice.text, /0310b574/, 'the service detail is stripped');
});

test('handlers: a blank second-org name is refused locally, and never reaches the channel', async () => {
  const calls = installIdentityApi({
    describe: async () => ({ ok: true, identity: signedOutVM({ signedIn: true, email: 'a@b.c' }) }),
  });
  let renders = 0;
  const ctx = { cloudOrgDraft: '   ', _render: () => { renders += 1; } };
  await accountActions['identity-bootstrap-new'](null, ctx, 'click');
  assert.equal(ctx.cloudIdentityNotice.kind, 'error');
  assert.match(ctx.cloudIdentityNotice.text, /Enter a name/);
  assert.ok(renders > 0, 'the refusal is painted, not swallowed');
  assert.equal(calls.filter((c) => c.name === 'establish').length, 0);
});

test('handlers: choosing an org pins THAT org id — never a name, never a guess', async () => {
  const calls = installIdentityApi({
    describe: async () => ({ ok: true, identity: signedOutVM({ signedIn: true, email: 'a@b.c' }) }),
  });
  const ctx = { _render: () => {} };
  await accountActions['identity-org-choose']({ dataset: { orgId: 'org-real-1' } }, ctx, 'click');
  const establish = calls.find((c) => c.name === 'establish');
  assert.deepEqual(establish.args[0], { orgId: 'org-real-1' });
  assert.equal(ctx.cloudIdentityNotice.kind, 'success');
});

test('handlers: the writer designation goes through the IDENTITY channel, never through settings.patch (R10)', async () => {
  const calls = installIdentityApi({
    describe: async () => ({ ok: true, identity: signedOutVM({ signedIn: true, established: true, orgId: 'o', email: 'a@b.c' }) }),
    memberships: async () => ({ ok: true, memberships: [{ orgId: 'o', orgName: 'Green Door Artists', role: 'owner', status: 'active' }] }),
  });
  const ctx = { _render: () => {} };
  await accountActions['identity-writer-toggle']({ dataset: { deviceRowId: 'dev-row-b', on: 'true' } }, ctx, 'click');

  const writerSet = calls.find((c) => c.name === 'writerSet');
  assert.ok(writerSet, 'the dedicated channel was used');
  assert.deepEqual(writerSet.args[0], { deviceRowId: 'dev-row-b', on: true });
  // The installed settings.patch throws on contact; reaching this line at all
  // proves nothing touched it.
  assert.equal(ctx.cloudIdentityNotice.kind, 'success');
  // And the roster is re-read from the CLOUD afterwards — the cloud is the
  // authority, so the local answer is never assumed.
  assert.ok(calls.some((c) => c.name === 'devices'), 'the cloud roster is re-read after the change');
});

test('handlers: a refused writer change says so, and the surface still re-reads the cloud', async () => {
  const calls = installIdentityApi({
    writerSet: async () => ({ error: 'that device is not in this org', code: 'E_IDENTITY_DEVICE_UNRESOLVED' }),
    describe: async () => ({ ok: true, identity: signedOutVM({ signedIn: true, established: true, orgId: 'o' }) }),
  });
  const ctx = { _render: () => {} };
  await accountActions['identity-writer-toggle']({ dataset: { deviceRowId: 'ghost', on: 'true' } }, ctx, 'click');
  assert.equal(ctx.cloudIdentityNotice.kind, 'error');
  assert.equal(ctx.cloudIdentityNotice.code, 'E_IDENTITY_DEVICE_UNRESOLVED');
  assert.ok(calls.some((c) => c.name === 'describe'), 'the VM is refreshed even after a refusal');
});

test('handlers: a legacy record the main process REFUSED to delete is reported as kept, not as done', async () => {
  installIdentityApi({
    migrate: async () => ({ ok: true, legacyPresent: true, legacyDeleted: false, verified: false, reason: 'E_IDENTITY_NOT_VERIFIED' }),
  });
  const ctx = { _render: () => {} };
  await accountActions['identity-legacy-clear'](null, ctx, 'click');
  assert.equal(ctx.cloudIdentityNotice.kind, 'error');
  assert.match(ctx.cloudIdentityNotice.text, /was kept/);
  assert.equal(ctx.cloudIdentityNotice.code, 'E_IDENTITY_NOT_VERIFIED');
});

test('handlers: a second command is refused while one is in flight — no interleaved identity writes', async () => {
  installIdentityApi();
  const ctx = { cloudIdentityBusy: 'signin', _render: () => {} };
  await accountActions['identity-refresh'](null, ctx, 'click');
  assert.equal(ctx.cloudIdentityBusy, 'signin', 'the in-flight command still owns the surface');
});

test('reloadIdentity: signed out clears the downstream reads instead of leaving stale ones', async () => {
  installIdentityApi({ describe: async () => ({ ok: true, identity: signedOutVM() }) });
  const ctx = { cloudMemberships: [{ orgId: 'stale' }], cloudDevices: [{ deviceRowId: 'stale' }] };
  await reloadIdentity(ctx);
  assert.equal(ctx.cloudMemberships, null);
  assert.equal(ctx.cloudDevices, null);
});

test('reloadIdentity: the bootstrap name is NEVER seeded and never clobbered — the org name is always typed', async () => {
  installIdentityApi({ describe: async () => ({ ok: true, identity: signedOutVM({ signedIn: true, email: 'a@b.c' }) }) });
  const fresh = { cloudOrgDraft: '' };
  await reloadIdentity(fresh);
  assert.equal(fresh.cloudOrgDraft, '', 'nothing is invented into the field');

  const typed = { cloudOrgDraft: 'Northline Records' };
  await reloadIdentity(typed);
  assert.equal(typed.cloudOrgDraft, 'Northline Records', 'a typed name is never clobbered');
});

test('handlers: the org-name input records keystrokes WITHOUT re-rendering (caret preservation)', () => {
  let rendered = 0;
  const ctx = { _render: () => { rendered += 1; } };
  accountActions['identity-org-name-input']({ value: 'Green Door Art' }, ctx, 'input');
  assert.equal(ctx.cloudOrgDraft, 'Green Door Art');
  assert.equal(rendered, 0);
  // Event-type gating survives: a click on the input is not a keystroke.
  accountActions['identity-org-name-input']({ value: 'ignored' }, ctx, 'click');
  assert.equal(ctx.cloudOrgDraft, 'Green Door Art');
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. WIRING
// ═══════════════════════════════════════════════════════════════════════════

test('wiring: the Account section is registered on the RAIL chassis, and restorable', async () => {
  // ── RETARGETED AT THE V5 MERGE (2026-08-22) ──────────────────────────────
  // This test was written against the legacy five-section Settings body: it
  // asserted an `account:` entry in screens/settings/index.js's `SECTIONS` map
  // and a sixth `SECTION_SEGMENTS` subbar pill. Neither is reachable — the
  // seam flipped `stateInit.settingsView` to 'rail' with nothing left to set
  // it back, so `resolveSection()` is never called and `subbar()` returns
  // null. Asserting them would have certified the surface as "wired" while
  // no navigation in the product could open it, which is the exact failure
  // this file's own header worries about one level down.
  //
  // The live mechanism is asserted instead: a rail item, a section module that
  // registers into the chassis registry, and the delegation (one Account
  // implementation, not two).
  // 2026-09-25 optimize-16 w1a (DESIGN-1.6 §5.9): Account is the "This Mac's
  // account" panel of Settings › Team; `account` resolves there through the
  // one alias table, and the Team page registers into the chassis.
  const aliasSrc = readSource('screens/settings/alias.js');
  assert.match(aliasSrc, /account: 'team'/, 'the alias table sends account to Team');
  const pageSrc = readSource('screens/settings/pages/team.js');
  assert.match(pageSrc, /registerSettingsSection\('team'/, 'the Team page registers into the chassis');
  assert.match(pageSrc, /renderAccountSection/, 'and composes the Account panel');

  const sectionSrc = readSource('screens/settings/sections/account.js');
  assert.match(
    sectionSrc,
    /import \{ renderSettingsAccount, reloadIdentity \} from '\.\.\/account\.js'/,
    'the section DELEGATES to the one implementation rather than copying it',
  );

  const idxSrc = readSource('screens/settings/index.js');
  assert.match(idxSrc, /import '\.\/pages\/team\.js'/, 'the boot barrel imports the page module');
  // DEFAULT_SECTION is unchanged — the legacy body's default is untouched by
  // the port, and the rail's own default must not move either.
  assert.match(idxSrc, /const DEFAULT_SECTION = 'appearance'/);
  const { SETTINGS_DEFAULT_SECTION } = await import(rendererUrl('screens/settings/rail.js'));
  assert.equal(SETTINGS_DEFAULT_SECTION, 'general', 'a bare Settings visit lands on General (2026-09-25 optimize-16 w1a)');

  const handlersSrc = readSource('screens/settings/handlers.js');
  assert.match(handlersSrc, /const SETTINGS_SECTIONS = new Set\(\[[^\]]*'account'/);
  const stateSrc = readSource('state/index.js');
  assert.match(stateSrc, /const SETTINGS_SECTIONS = new Set\(\[[^\]]*'account'/);

  // The registry itself, not just the source text.
  const { getScreenMeta } = await import(rendererUrl('core/screens.js'));
  await import(rendererUrl('screens/index.js'));
  const meta = getScreenMeta('settings');
  for (const key of ['cloudIdentity', 'cloudIdentityBusy', 'cloudIdentityNotice', 'cloudMemberships', 'cloudDevices', 'cloudOrgDraft']) {
    assert.ok(meta.ctxKeys.includes(key), `ctxKeys declares '${key}'`);
    assert.ok(Object.prototype.hasOwnProperty.call(meta.stateInit, key), `stateInit seeds '${key}'`);
  }
  // The seeds must distinguish "not read yet" from "the cloud says none".
  assert.equal(meta.stateInit.cloudMemberships, null);
  assert.equal(meta.stateInit.cloudDevices, null);
  assert.equal(meta.stateInit.cloudOrgDraft, '');
});


test('wiring: the topbar account popover carries the identity entry point, and claims no sign-in state', async () => {
  const { renderShell } = await import(rendererUrl('layout/shell.js'));
  const args = {
    workspace: { artists: [], name: 'Green Door Artists', user: { name: 'Alec', email: 'alec@example.com' } },
    route: 'today',
    activeArtistId: null,
    bodyHtml: '<div>body</div>',
    themeMode: 'dark',
    theme: { mode: 'dark', preset: 'indigo', cardStyle: 'outlined' },
    notice: null,
    activity: { items: [], open: false },
    accountMenuOpen: true,
  };
  const open = renderShell(args);
  // ── RETARGETED AGAIN (2026-09-25 optimize-16 w1d, DESIGN-1.6 §5.1) ──────
  // The avatar menu's identity entry point is now its SYNC ROW: "Team sync
  // off · this Mac only · Turn on…", whose Turn on… is the shared Settings
  // deep link to Team (the page that holds account + sync, alias 'account' →
  // 'team', screens/settings/alias.js). The row renders ONLY when the shell
  // was handed a real identity read — with none, it claims no sign-in state.
  assert.doesNotMatch(open, /acct-sync/, 'no identity read → no sync claim at all');
  assert.doesNotMatch(open, /Sign(ed)? in|Team sync on/i);
  assert.match(open, /data-action="route" data-route="settings"[^>]*>[\s\S]*?Settings…/, 'Settings… stays in the menu');
  const signedOut = renderShell({ ...args, identity: { signedIn: false, email: null } });
  const item = signedOut.match(/<div class="acct-sync"[\s\S]*?<\/div>/);
  assert.ok(item, 'a real identity read draws the sync row');
  assert.match(item[0], /Team sync off · this Mac only/);
  assert.match(item[0], /data-action="route" data-route="settings" data-section="team">Turn on…<\/button>/);
  const signedIn = renderShell({ ...args, identity: { signedIn: true, email: 'alec@example.com' } });
  assert.match(signedIn, /Team sync on · alec@example\.com/);
  assert.match(signedIn, /data-action="identity-signout"/, 'Sign out appears only when signed in');
  assert.doesNotMatch(signedOut, /data-action="identity-signout"/);

  const closed = renderShell({ ...args, accountMenuOpen: false });
  assert.doesNotMatch(closed, /id="acctmenu"/, 'the entry point lives inside the popover');
});

test('wiring: the identity-open action navigates to Settings › Account from any route', async () => {
  const mod = await import(rendererUrl('screens/settings/handlers.js'));
  const src = readSource('screens/settings/handlers.js');
  assert.ok(typeof mod.actions['identity-open'] === 'function', 'registered in the merged settings map');
  // Same-route and cross-route paths both exist and both land on 'account'.
  assert.match(src, /ctx\.route === 'settings'/);
  // ── RETARGETED AT THE V5 MERGE (2026-08-22) ──────────────────────────────
  // It used to write `ctx.settingsSection`, the LEGACY body's key, which the
  // live rail chassis never reads — so both branches landed on the default
  // section (Organization) and the cloud CTAs that dispatch this action would
  // have shown nothing about the account. It writes `settingsSectionId` now,
  // the key `renderSettingsChassis` actually resolves against.
  // 2026-09-25 optimize-16 w1a: the account panel lives on Team.
  assert.match(src, /ctx\.settingsSectionId = 'team'/);
  assert.doesNotMatch(src, /ctx\.settingsSection = 'account'/, 'the dead legacy key must not be written');
  assert.match(src, /ctx\.accountMenuOpen = false/, 'the popover is closed before navigating');
});

test('wiring: the Account section never reaches for settings.patch or names the two guarded keys, in CODE', () => {
  // Comments are stripped first, on purpose. This file's header explains at
  // length why `syncInstallId` / `syncAdminWriterDeviceId` may not be reached
  // through the settings channel, and a naive grep would trip over the
  // explanation of the rule while missing a real violation — the same
  // grep-over-source trap tests/settings-rehome.test.js already records.
  const code = readSource('screens/settings/account.js')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ''))
    .join('\n');
  assert.doesNotMatch(code, /settings\s*\.\s*patch/, 'no settings-patch call site');
  assert.doesNotMatch(code, /syncInstallId/, 'the install id is never named in code');
  assert.doesNotMatch(code, /syncAdminWriterDeviceId/, 'the designation key is never named in code');
  // And the positive half: the writer designation has exactly one route out.
  assert.match(code, /apiSetWriter\(\{ deviceRowId, on \}\)/);
});
