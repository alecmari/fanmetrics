'use strict';

// settings-account-invite-redeem.test.js — D4: "Enter your invitation" on
// Settings › Account.
//
// The gap this closes: `identity:memberships` is scoped `status=eq.active`
// (electron/identity/cloud-rpc.js `listMemberships`), so an invited-but-not-
// yet-redeemed teammate has NO membership row and would otherwise land on
// `_chooserSection`'s zero-membership branch and see only "create a new
// organization" — the wrong door for someone joining an existing team
// (SD-58/59: accounts are owner-created, a teammate does not bootstrap).
// `_inviteSection` is the missing door: it redeems the token via the
// ALREADY-LIVE `team:cloud:invite:accept` channel (screens/data/team/
// cloud-adapter.js's `acceptInvitation`, reused here — no new IPC), so a
// membership row exists before the org chooser is ever reached.

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}

let renderSettingsAccount, accountActions;

test.before(async () => {
  const mod = await import(rendererUrl('screens/settings/account.js'));
  renderSettingsAccount = mod.renderSettingsAccount;
  accountActions = mod.accountActions;
});

afterEach(() => {
  delete globalThis.window;
  delete globalThis.document;
});

function signedOutVM(over = {}) {
  return {
    available: true,
    enabled: true,
    signedIn: false,
    email: null,
    uid: null,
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

// ═══════════════════════════════════════════════════════════════════════════
// 1. VIEW
// ═══════════════════════════════════════════════════════════════════════════

test('view: signed in, no membership → the invite-redeem door renders ABOVE the bootstrap form', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'zoe@greendoor.example' }),
    cloudMemberships: [],
  });
  assert.match(html, /data-action="identity-invite-redeem"/);
  assert.match(html, /id="set-account-invite-token"/);
  const inviteIdx = html.indexOf('set-account-invite');
  const bootstrapIdx = html.indexOf('data-action="identity-bootstrap"');
  assert.ok(inviteIdx > -1 && bootstrapIdx > -1 && inviteIdx < bootstrapIdx,
    'redeeming an invitation is offered before "create a new organization"');
});

test('view: signed in, ALREADY has a membership but not established → invite door still renders', () => {
  // An account can hold one membership and still be mid-redeem of an
  // unrelated invitation to a second organization.
  const html = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, email: 'zoe@greendoor.example' }),
    cloudMemberships: [{ orgId: 'org-1', orgName: 'Green Door Artists', role: 'manager', status: 'active', joinedAt: null }],
  });
  assert.match(html, /data-action="identity-invite-redeem"/);
});

test('view: not signed in → no invite-redeem control (nothing that could not succeed)', () => {
  const html = renderSettingsAccount({}, { cloudIdentity: signedOutVM() });
  assert.doesNotMatch(html, /data-action="identity-invite-redeem"/);
});

test('view: established (device already enrolled) → no invite-redeem control, the door has done its job', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ signedIn: true, established: true, orgId: 'org-1', email: 'a@b.c', deviceRowId: 'd1' }),
    cloudMemberships: [{ orgId: 'org-1', orgName: 'Green Door Artists', role: 'manager', status: 'active', joinedAt: null }],
    cloudDevices: [],
  });
  assert.doesNotMatch(html, /data-action="identity-invite-redeem"/);
});

test('view: sync switched off → no invite-redeem control, same as every other identity control', () => {
  const html = renderSettingsAccount({}, {
    cloudIdentity: signedOutVM({ available: true, enabled: false, disabledReason: { code: 'E_INAPP_SYNC_DISABLED', message: 'off' } }),
  });
  assert.doesNotMatch(html, /data-action="identity-invite-redeem"/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. HANDLER
// ═══════════════════════════════════════════════════════════════════════════

function installInviteDom({ token = '' } = {}) {
  const els = { 'set-account-invite-token': { value: token } };
  globalThis.document = { getElementById: (id) => els[id] || null };
  return els;
}

function installApi({ inviteAccept } = {}) {
  const calls = [];
  const record = (name, fn) => async (...args) => { calls.push({ name, args }); return fn ? fn(...args) : { ok: true }; };
  globalThis.window = {
    api: {
      v2: {
        identity: {
          describe: record('describe', async () => ({ ok: true, identity: signedOutVM({ signedIn: true, email: 'zoe@greendoor.example' }) })),
          memberships: record('memberships', async () => ({ ok: true, memberships: [] })),
        },
        // The channel `acceptInvitation` (screens/data/team/cloud-adapter.js)
        // actually calls — `window.api.v2.team.inviteAccept`
        // (electron/ipc-contract.js TEAM_CLOUD.INVITE_ACCEPT), NOT v2.identity.
        team: {
          inviteAccept: record('inviteAccept', inviteAccept || (async () => ({
            ok: true, orgId: 'org-new', role: 'manager', status: 'active', admitVerified: true, seatId: 'seat-1',
          }))),
        },
      },
    },
  };
  return calls;
}

test('handler: an empty token refuses locally and never calls the channel', async () => {
  const calls = installApi();
  installInviteDom({ token: '   ' });
  const ctx = { _render: () => {} };
  await accountActions['identity-invite-redeem'](null, ctx, 'click');
  assert.equal(calls.length, 0, 'nothing is sent for a blank token');
  assert.equal(ctx.cloudIdentityNotice.kind, 'error');
  assert.match(ctx.cloudIdentityNotice.text, /token/i);
});

test('handler: the token is sent trimmed, through the EXISTING team:cloud:invite:accept channel, then the field is cleared', async () => {
  const calls = installApi();
  const els = installInviteDom({ token: '  abc123token  ' });
  const ctx = { _render: () => {} };
  await accountActions['identity-invite-redeem'](null, ctx, 'click');

  const call = calls.find((c) => c.name === 'inviteAccept');
  assert.ok(call, 'the already-live inviteAccept channel was called — no new IPC');
  assert.deepEqual(call.args[0], { token: 'abc123token' });
  assert.equal(els['set-account-invite-token'].value, '', 'the token is cleared from the DOM after the call resolves');
  assert.doesNotMatch(JSON.stringify(ctx), /abc123token/, 'the token never survives into ctx');
  assert.equal(ctx.cloudIdentityNotice.kind, 'success');
  assert.match(ctx.cloudIdentityNotice.text, /organization below/i);
  assert.equal(ctx.cloudIdentityBusy, false, 'the busy flag is always released');

  // `_command`'s own choreography re-reads memberships afterwards — the newly
  // redeemed org is what makes "Use this organization" (door 3) appear on the
  // very next paint.
  assert.ok(calls.some((c) => c.name === 'memberships'), 'memberships are re-read after redeeming');
});

test('handler: a refused token (already used / expired / invalid) surfaces the CLOUD\'s typed refusal, and still clears the field', async () => {
  const calls = installApi({
    inviteAccept: async () => ({ error: 'invitation already redeemed', code: 'E_INVITE_USED' }),
  });
  const els = installInviteDom({ token: 'stale-token' });
  const ctx = { _render: () => {} };
  await accountActions['identity-invite-redeem'](null, ctx, 'click');
  assert.equal(ctx.cloudIdentityNotice.kind, 'error');
  assert.equal(ctx.cloudIdentityNotice.code, 'E_INVITE_USED');
  assert.match(ctx.cloudIdentityNotice.text, /already been used/i);
  assert.equal(els['set-account-invite-token'].value, '');
  assert.ok(calls.some((c) => c.name === 'inviteAccept'));
});

test('handler: a non-click event type is ignored', async () => {
  const calls = installApi();
  installInviteDom({ token: 'abc' });
  const ctx = { _render: () => {} };
  await accountActions['identity-invite-redeem'](null, ctx, 'keydown');
  assert.equal(calls.length, 0);
});
