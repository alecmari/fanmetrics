'use strict';

// tests/settings-team-invite.test.js — Settings › Team & devices, the OWNER's
// invitation door.
//
// The defect this pins: the issue path (`issueInvitation` over the live
// `team:cloud:invite:issue` channel) was tested end to end but had no UI on any
// registered route, while the live Team & devices section told the owner that
// working with other people was not available at all — in a build that ships
// the coworker alpha.
//
// Six things are pinned, and each one is a property the surface can lose
// silently:
//
//   1. Signed in and connected → the real form renders.
//   2. The role control cannot offer `owner`, in the markup and in the guard.
//   3. THE COPY CEREMONY. The token is shown exactly once; a second render of
//      the same state does not re-show it; leaving and returning does not
//      either; and it never appears in an attribute.
//   4. Each typed refusal renders its own message —
//      `E_INVITE_ACTIVE_EXISTS` (with and without a named blocking
//      invitation), `reinvite:true`'s role CHANGE, and a non-admin refusal.
//   5. Not signed in / not connected → no form, and the surface points at
//      Settings › Account.
//   6. The retired false claims are gone.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SECTION_URL = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'settings', 'sections', 'team.js');

let section;

test.before(async () => {
  section = await import(SECTION_URL);
});

// ── fixtures ────────────────────────────────────────────────────────────────

function identity(patch = {}) {
  return {
    available: true,
    enabled: true,
    signedIn: true,
    established: true,
    loadError: null,
    ...patch,
  };
}

function vmWith(team) {
  return { team };
}

function baseTeam(patch = {}) {
  return {
    identity: identity(),
    draft: { email: '', role: '' },
    busy: false,
    notice: null,
    issued: null,
    error: null,
    ...patch,
  };
}

const strip = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');

// ── 1 · the form ────────────────────────────────────────────────────────────

test('signed in and connected: the real invite form renders', () => {
  const html = section.renderTeamSection(vmWith(baseTeam()), {});

  assert.match(html, /data-action="sn-team-invite-email"/, 'the email field is a real control');
  assert.match(html, /data-action="sn-team-invite-role"/, 'the role control is a real control');
  assert.match(html, /data-action="sn-team-invite-issue"/, 'the issue action is a real control');
  assert.match(strip(html), /Invite a teammate/, 'and the panel says what it is');

  // House law: delegated actions only.
  assert.ok(!/\son[a-z]+\s*=/.test(html), 'no inline on* handler');
  assert.ok(!/javascript:/.test(html), 'no javascript: URL');
});

test('the still-true limits survive: no email is sent, the ceilings are real, enrolment is pull-only', () => {
  const text = strip(section.renderTeamSection(vmWith(baseTeam()), {}));
  assert.match(text, /No invitation email is sent/i);
  assert.match(text, /Seats and device slots are capped/i);
  assert.match(text, /pull-only/i);
});

// ── 2 · the role control ────────────────────────────────────────────────────

test('the role control cannot offer owner — in the markup and in the guard', () => {
  const html = section.renderTeamSection(vmWith(baseTeam()), {});

  assert.ok(!/value="owner"/.test(html), 'no owner option is rendered');
  assert.ok(!/data-value="owner"/.test(html), 'and none is rendered as a menu item either');

  assert.deepEqual(
    [...section.INVITE_ROLES],
    ['admin', 'manager', 'artist', 'viewer'],
    'the renderer mirrors the server’s invitable roles, owner excluded',
  );

  // The guard: a crafted value never reaches the draft.
  const ctx = { settingsChassis: { team: baseTeam() }, _render() {} };
  section.teamSectionActions['sn-team-invite-role'](
    { value: 'owner' }, ctx, 'change',
  );
  assert.equal(ctx.settingsChassis.team.draft.role, '', 'owner is refused by the handler');

  section.teamSectionActions['sn-team-invite-role']({ value: 'manager' }, ctx, 'change');
  assert.equal(ctx.settingsChassis.team.draft.role, 'manager', 'a real role is accepted');
});

// ── 3 · the copy ceremony ───────────────────────────────────────────────────

const TOKEN = 'inv_9f3ac0d18b5e4c27aa61';

function issuedTeam(patch = {}) {
  const { issued: issuedPatch, ...rest } = patch;
  return baseTeam({
    ...rest,
    issued: {
      invitationId: 'a1b2c3d4-0000-4000-8000-000000000001',
      email: 'bandmate@example.com',
      role: 'manager',
      expiresAt: '2026-08-29T14:32:00.000Z',
      reinvite: false,
      existingRole: null,
      existingRoleLabel: null,
      ...(issuedPatch || {}),
    },
  });
}

async function issueOnce(ctx, invitation) {
  // Drive the real handler so the token reaches the cell exactly the way the
  // live click does — the test never plants it directly.
  const mod = section;
  const prior = globalThis.window;
  globalThis.window = {
    api: {
      v2: {
        team: {
          inviteIssue: async () => ({ ok: true, invitation }),
        },
      },
    },
  };
  try {
    await mod.teamSectionActions['sn-team-invite-issue'](null, ctx, 'click');
  } finally {
    if (prior === undefined) delete globalThis.window;
    else globalThis.window = prior;
  }
}

test('the token survives repaints until the ceremony ends, then is not re-shown', async () => {
  section.clearIssuedToken();

  const ctx = {
    settingsChassis: { team: baseTeam({ draft: { email: 'bandmate@example.com', role: 'manager' } }) },
    _render() {},
  };
  await issueOnce(ctx, {
    invitationId: 'a1b2c3d4-0000-4000-8000-000000000001',
    token: TOKEN,
    expiresAt: '2026-08-29T14:32:00.000Z',
    email: 'bandmate@example.com',
    role: 'manager',
    reinvite: false,
    existingRole: null,
  });

  const vm = ctx.settingsChassis;
  assert.ok(
    JSON.stringify(vm).indexOf(TOKEN) === -1,
    'the token is NOT on the view model — it never becomes state',
  );

  const first = section.renderTeamSection(vm, {});
  assert.ok(first.includes(TOKEN), 'the first render shows the token');
  assert.match(first, /data-action="sn-team-invite-copy"/, 'with a copy control');
  assert.match(strip(first), /only time it will be shown/i, 'and says it will not be shown again');
  assert.match(strip(first), /Aug 29 2026, 14:32 UTC/, 'and names the expiry it was given');

  // xss-b-r1-2: a repaint (activity tick) must NOT erase the only copy.
  const second = section.renderTeamSection(vm, {});
  assert.ok(second.includes(TOKEN), 'a re-render still shows it');
  // It is gone once the ceremony ends (copy / revoke / new invite / re-entry).
  section.clearIssuedToken();
  const third = section.renderTeamSection(vm, {});
  assert.ok(!third.includes(TOKEN), 'after the ceremony ends it is not re-shown');
  assert.match(strip(third), /shown once/i, 'it says the token is gone instead');
  assert.match(third, /data-action="sn-team-invite-revoke"/, 'and offers the one recovery there is');
});

test('the token never appears in an attribute, a title or an aria label', async () => {
  section.clearIssuedToken();
  const ctx = {
    settingsChassis: { team: baseTeam({ draft: { email: 'a@example.com', role: 'viewer' } }) },
    _render() {},
  };
  await issueOnce(ctx, {
    invitationId: 'id-1', token: TOKEN, expiresAt: '2026-08-29T14:32:00.000Z',
    email: 'a@example.com', role: 'viewer', reinvite: false, existingRole: null,
  });

  const html = section.renderTeamSection(ctx.settingsChassis, {});
  assert.ok(html.includes(TOKEN), 'precondition: this render is the one that shows it');

  for (const m of html.matchAll(/\s(?:title|aria-label|data-[a-z-]+|value|placeholder)="([^"]*)"/g)) {
    assert.ok(!m[1].includes(TOKEN), `the token leaked into an attribute: ${m[0]}`);
  }
});

test('leaving the section drops the token unread — returning cannot re-show it', async () => {
  section.clearIssuedToken();
  const state = {
    settingsChassis: { team: baseTeam({ draft: { email: 'a@example.com', role: 'artist' } }) },
    _render() {},
  };
  await issueOnce(state, {
    invitationId: 'id-2', token: TOKEN, expiresAt: '2026-08-29T14:32:00.000Z',
    email: 'a@example.com', role: 'artist', reinvite: false, existingRole: null,
  });

  // Re-entering the section runs its loader, which empties the cell AND drops
  // the issued record. No identity channel is present here, so the VM is null —
  // which is its own honest state, not this test's subject.
  await section.loadTeamSection(state);
  assert.equal(state.settingsChassis.team.issued, null, 'the issued record does not survive re-entry');

  const html = section.renderTeamSection(state.settingsChassis, {});
  assert.ok(!html.includes(TOKEN), 'and neither does the token');
});

// ── 4 · typed refusals ──────────────────────────────────────────────────────

test('E_INVITE_ACTIVE_EXISTS names the blocking invitation and offers the revoke', () => {
  const html = section.renderTeamSection(vmWith(baseTeam({
    error: {
      code: 'E_INVITE_ACTIVE_EXISTS',
      message: 'A live invitation for that address already exists. Revoke it before issuing another.',
      blockingInvitationId: 'b7c8d9e0-0000-4000-8000-000000000002',
    },
  })), {});

  const text = strip(html);
  assert.match(text, /E_INVITE_ACTIVE_EXISTS/, 'the typed code is printed');
  assert.match(text, /A live invitation for that address already exists/);
  assert.match(text, /b7c8d9e0-0000-4000-8000-000000000002/, 'the blocking invitation is named');
  assert.match(html, /data-action="sn-team-invite-revoke"/, 'and the instruction is an action');
  assert.match(
    text,
    /does not state an expiry/i,
    'the refusal carries no expiry, so none is invented',
  );
});

test('E_INVITE_ACTIVE_EXISTS with no named invitation offers no untargeted button', () => {
  const html = section.renderTeamSection(vmWith(baseTeam({
    error: {
      code: 'E_INVITE_ACTIVE_EXISTS',
      message: 'A live invitation for that address already exists. Revoke it before issuing another.',
      blockingInvitationId: null,
    },
  })), {});
  assert.ok(!/data-action="sn-team-invite-revoke"/.test(html), 'no revoke button without a target');
  assert.match(strip(html), /could not determine which one/i, 'the honest copy is used instead');
});

test('a non-admin refusal is printed as the database’s answer, not paraphrased', () => {
  const html = section.renderTeamSection(vmWith(baseTeam({
    error: {
      code: 'E_INVITE_FORBIDDEN',
      message: 'Only an owner or admin of this organization can manage invitations.',
      blockingInvitationId: null,
    },
  })), {});
  const text = strip(html);
  assert.match(text, /Only an owner or admin of this organization can manage invitations\./);
  assert.match(text, /E_INVITE_FORBIDDEN/);
  // The form stays: whether this account may invite is the database's call, and
  // hiding the control would mean duplicating the server's policy here.
  assert.match(html, /data-action="sn-team-invite-issue"/);
});

test('reinvite:true states plainly that redeeming CHANGES an existing member’s role', () => {
  const html = section.renderTeamSection(vmWith(issuedTeam({
    issued: {
      reinvite: true,
      existingRole: 'viewer',
      existingRoleLabel: 'Viewer',
    },
  })), {});
  const text = strip(html);
  assert.match(text, /already a member of this organization/i);
  assert.match(text, /as Viewer/, 'the role it would change FROM is named');
  assert.match(text, /CHANGES their role to Manager/, 'and the role it would change TO');
});

test('an unparseable expiry is not guessed at', () => {
  const html = section.renderTeamSection(vmWith(issuedTeam({
    issued: { expiresAt: 'whenever' },
  })), {});
  const text = strip(html);
  assert.match(text, /did not report an expiry/i);
  assert.ok(!/UTC/.test(text.split('Expires')[1] || ''), 'no fabricated moment');
});

// ── 5 · the states with no form ─────────────────────────────────────────────

for (const [label, patch, phrase] of [
  ['not signed in', { signedIn: false, established: false }, /not signed in to a cloud account/i],
  ['signed in but not connected', { established: false }, /not connected to an organization/i],
  ['sync switched off', { enabled: false }, /switched off on this Mac/i],
]) {
  // 2026-09-25 optimize-16 w1a: the account panel is on the same Team page,
  // so the state names where to act ("This Mac's account" above) instead of
  // drawing a door to a page it is already on.
  test(`${label}: no dead form, and the surface points at the account panel above`, () => {
    const html = section.renderTeamSection(
      vmWith(baseTeam({ identity: identity(patch) })), {},
    );
    assert.ok(!/data-action="sn-team-invite-issue"/.test(html), 'no form that cannot succeed');
    assert.match(strip(html), phrase, 'it says which state it is in');
    assert.match(strip(html), /This Mac.s account.{0,4} above/, 'and names where to act');
    assert.ok(!/data-action="rail"/.test(html), 'no door to the page it is already on');
  });
}

test('a build with no cloud surface says so, and offers nothing', () => {
  const html = section.renderTeamSection(
    vmWith(baseTeam({ identity: identity({ available: false }) })), {},
  );
  assert.ok(!/data-action="sn-team-invite-issue"/.test(html));
  assert.match(strip(html), /no cloud surface/i);
});

test('nothing read yet is its own state, and is not a denial', () => {
  const html = section.renderTeamSection(null, {});
  const text = strip(html);
  assert.match(text, /Reading this Mac’s cloud identity/i);
  assert.ok(!/not available yet/i.test(text));
});

// ── 6 · escaping ────────────────────────────────────────────────────────────

test('every external value is escaped — email, role, ids and the server’s own message', () => {
  const html = section.renderTeamSection(vmWith(baseTeam({
    draft: { email: '"><img src=x onerror=alert(1)>', role: 'manager' },
    issued: {
      invitationId: '<script>a</script>',
      email: '<b>evil@example.com</b>',
      role: '<i>manager</i>',
      expiresAt: '2026-08-29T14:32:00.000Z',
      reinvite: true,
      existingRole: '<u>viewer</u>',
      existingRoleLabel: '<u>Viewer</u>',
    },
    error: {
      code: '<script>b</script>',
      message: '<img src=x onerror=alert(2)>',
      blockingInvitationId: '"><svg onload=alert(3)>',
    },
  })), {});

  // Every payload survives only in its escaped form. `onerror=` still occurs as
  // inert TEXT, which is the correct outcome — what must not occur is the
  // element or the attribute it would have become. (The section's own markup
  // legitimately contains an inline svg: the dropdown's chevron. So the pins
  // name the PAYLOADS, not the tag names.)
  for (const payload of [
    '<script>a</script>',
    '<script>b</script>',
    '<b>evil@example.com</b>',
    '<i>manager</i>',
    '<u>Viewer</u>',
    '<img src=x onerror=alert(2)>',
    '"><svg onload=alert(3)>',
    '"><img src=x onerror=alert(1)>',
  ]) {
    assert.ok(!html.includes(payload), `an unescaped payload reached the markup: ${payload}`);
  }
  assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/, 'the server message renders as text');
  assert.match(html, /&lt;script&gt;/, 'and so does the typed code');

  // The blocking-invitation branch has its own render path, so it gets its own
  // payload rather than riding on the one above.
  const blocking = section.renderTeamSection(vmWith(baseTeam({
    error: {
      code: 'E_INVITE_ACTIVE_EXISTS',
      message: 'A live invitation for that address already exists.',
      blockingInvitationId: '"><svg onload=alert(3)>',
    },
  })), {});
  assert.ok(!blocking.includes('"><svg onload=alert(3)>'), 'the blocking id is escaped in text');
  assert.ok(
    !/data-key="[^"]*<|data-key="[^"]*"[^>]*onload/.test(blocking),
    'and in the attribute the revoke control carries',
  );
  assert.match(blocking, /&lt;svg onload/, 'it renders as inert text');
});
