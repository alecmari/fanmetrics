// screens/settings/account.js — Settings · Account (U1 R8, the in-app CLOUD
// identity surface).
//
// This is where an app instance signs in to the cloud, resolves or bootstraps
// its organization, enrols this Mac as a device, and designates which device
// publishes evidence. It is the renderer half of `electron/identity/**`.
//
// ── WHAT THIS SECTION IS NOT ────────────────────────────────────────────────
//
// It is not the Organization section. That one edits the LOCAL tenant's display
// identity (name/avatar/accent). This one is the CLOUD account: which Supabase
// user is signed in, which org row this device is bound to, and which device
// holds the evidence-writer designation. Two different authorities, deliberately
// two different sections.
//
// It is not the legacy Team & Devices pairing surface either. That flow (invite
// codes, SAS words, mesh pairing) is superseded — its affordances are gated in
// screens/data/team/view.js — while its roster/freshness/conflicts content
// stays exactly where DESIGN-SPEC §4.7 puts it.
//
// ── LAW THIS FILE OBEYS ─────────────────────────────────────────────────────
//
// * BRAND. The product is "Fanmetrics". An organization name is TENANT
//   DATA: it reaches this file only as a value the CLOUD returned or the owner
//   typed, always escaped at its render site, and NO tenant's name is written
//   into this source. That is not a style preference — the design gate fails
//   the build on a tenant brand string anywhere under this tree, and the
//   bootstrap field is deliberately blank rather than pre-filled with a guess
//   about whose organization this is.
// * ESCAPING. Emails, org names, device labels, install ids and every cloud
//   refusal message are user- or server-derived. Every one of them goes through
//   escapeHtml at its render site. No exceptions, no "already escaped upstream".
// * NO CREDENTIAL EVER ENTERS STATE. The password lives in an uncontrolled
//   input, is read once at submit, is handed to the adapter, and the field is
//   cleared. It is never written to `ctx`, never re-rendered into markup, never
//   logged. The renderer NEVER sees an access or refresh token — the identity
//   DTOs are token-free by construction on the main-process side.
// * NO SETTINGS BACK DOOR. `syncInstallId` and `syncAdminWriterDeviceId` are
//   absent from `ALLOWED_SETTINGS_KEYS` on purpose, so nothing in this file
//   reaches for them. The writer designation moves only through the identity
//   channel, which validates the target against the CLOUD roster and lets the
//   database's own role policy decide. The ONE setting this surface does write
//   is the master switch `inappSyncEnabled`, which IS allow-listed and IS
//   strictly type-checked by the main process — and it moves through
//   adapters/identity-adapter.js like every other call here, so no view file
//   touches `window.api`.
// * REFUSALS ARE SHOWN, NOT SWALLOWED — BUT NEVER IN THE SERVICE'S OWN WORDS.
//   A typed refusal (most sharply `E_ORG_BOOTSTRAP_FORBIDDEN` — this account is
//   not on the cloud's bootstrap allowlist) renders as itself, WITH ITS CODE. A
//   UI that hid it would leave the user staring at a button that silently does
//   nothing. What is NOT shown is the service's raw text: FU-SY-6's
//   verification round moved the PostgREST body out of the error message
//   (electron/identity/cloud-rpc.js) and made the copy canonical per code
//   (`REFUSAL_COPY` in adapters/identity-adapter.js), because a redacted body
//   is still a body — schema names, constraint names and function signatures
//   are not secrets but they are not user-facing either.
// * DELEGATED ACTIONS ONLY. `data-action` attributes, no inline `on*` handlers,
//   no DOM construction. All action names are NEW (`identity-*`) — the legacy
//   `team-*` names are registered globally by the Data screen and reusing one
//   would be silently shadowed.
import { icon } from '../../icons.js';
import { escapeHtml } from '../../lib.js';
import { badge } from '../../components/ui.js';
import { toggle } from '../../components/controls.js';
import { section, guidedEmpty, quietNote } from '../../components/section-grammar.js';
import { row as snRow } from './row.js';
import { infoTip } from '../../components/figure-kit.js';
import {
  loadIdentityVM,
  loadMemberships,
  loadDevices,
  signIn as apiSignIn,
  signOut as apiSignOut,
  establishIdentity as apiEstablish,
  setWriterDevice as apiSetWriter,
  finalizeLegacyMigration as apiFinalizeLegacy,
  setInappSyncEnabled as apiSetInappSyncEnabled,
  handoffPublishFailed,
  HANDOFF_HELD_TEXT,
} from '../../adapters/identity-adapter.js';
// D4 (teammate onboarding card) — the ONE reuse of the KEEP-DORMANT Data ›
// Team surface (screens/data/team/cloud-adapter.js, U4.3/U1.1b R1). That
// screen's ROUTE stays unregistered; this is a plain function import of its
// already-live, already-tested `acceptInvitation` — a thin wrapper over the
// existing `window.api.v2.team.inviteAccept` channel
// (electron/ipc-contract.js TEAM_CLOUD.INVITE_ACCEPT) — so redeeming an
// invitation is reachable from the ONE cloud-identity surface this build's
// navigation can actually reach (Settings › Account) without adding any IPC.
import { acceptInvitation as apiAcceptInvitation } from '../data/team/cloud-adapter.js';

const EMAIL_INPUT_ID = 'set-account-email';
const PASSWORD_INPUT_ID = 'set-account-password';
const INVITE_TOKEN_INPUT_ID = 'set-account-invite-token';

// The bootstrap field's placeholder. Generic ON PURPOSE: the organization name
// is an RPC PARAMETER the owner supplies, not something this build knows, and
// pre-filling a tenant's name here would both violate the brand law and quietly
// decide for the user what their organization is called.
const ORG_NAME_PLACEHOLDER = 'Your organization';

// ── Small shared bits ───────────────────────────────────────────────────────

function _notice(ctx) {
  const n = ctx && ctx.cloudIdentityNotice;
  if (!n || !n.text) return '';
  const tone = n.kind === 'error' ? 'error' : (n.kind === 'success' ? 'success' : 'info');
  // The typed code rides along as a dry mono suffix. A user does not need it,
  // but the person reading a support transcript does, and inventing a friendly
  // paraphrase of a database refusal is how honest failures become mysteries.
  const codeHtml = n.code
    ? `<span class="mono sm muted"> · ${escapeHtml(n.code)}</span>`
    : '';
  return `
    <div class="reset-banner ${tone}" role="status">
      <span class="reset-banner-text">${escapeHtml(n.text)}${codeHtml}</span>
      <button class="reset-banner-dismiss" data-action="identity-notice-dismiss" aria-label="Dismiss">${icon('close', { size: 13 })}</button>
    </div>`;
}

// A stacked group of rows.
//
// NO NEW CSS. This unit owns no style partial, so every class used in this file
// is an EXISTING primitive: `.ws-field` supplies the 6px vertical rhythm
// (00-base.css), `.row-flex.between.gap10` the row layout, and the `set-account-*`
// names are unstyled identity hooks for tests and future styling — the same
// convention screens/data/team/view.js already uses for its `tm-*-card` markers.
function _rows(html) {
  return `<div class="ws-field set-account-rows">${html}</div>`;
}

// A dry label/value row. `value` is ALWAYS escaped; `mono` only changes the
// face, never the escaping.
function _detailRow(label, value, { mono = false, missing = 'Not set' } = {}) {
  const has = typeof value === 'string' && value !== '';
  const cls = `set-account-val${mono ? ' mono' : ''}${has ? '' : ' muted'}`;
  return `
    <div class="row-flex between gap10 set-account-row">
      <span class="muted sm">${escapeHtml(label)}</span>
      <span class="${cls}">${escapeHtml(has ? value : missing)}</span>
    </div>`;
}

function _orgLabel(vm, memberships) {
  const rows = Array.isArray(memberships) ? memberships : [];
  const match = rows.find((m) => m.orgId === vm.orgId) || null;
  if (match && match.orgName) return match.orgName;
  return vm.orgId || '';
}

// ── The master switch (the 1.0.2 enable control) ────────────────────────────
//
// WHY THIS CONTROL EXISTS. `settings.inappSyncEnabled` gates all nine identity
// channels, all seven `team:cloud:*` channels and every `v2:sync:*` channel. It
// shipped with NO renderer writer, so turning sync on for a machine meant
// hand-editing a JSON file inside that install's userData directory. That is an
// instruction nobody can honestly give a coworker, and the onboarding runbook
// had to carry it as a documented defect. This is the control that retires it.
//
// WHAT THE COPY MAY CLAIM, AND WHAT IT MAY NOT. Turning this on makes the
// channels ANSWER. It does not sign anyone in — a Mac with no cloud session
// skips both halves of every sync cycle as `E_SYNC_NO_SESSION` — and it does
// not make this Mac the evidence writer, which only an owner can designate
// through the cloud. Copy that said "start syncing" would be promising the
// outcome of two later steps, and the person who then saw nothing sync would be
// looking for a bug in the wrong place.
//
// STATE COMES FROM THE MAIN PROCESS, NOT FROM A LOCAL COPY OF THE RULE.
// `vm.enabled` is the identity describe channel's own verdict (false when the
// main process refused with `E_INAPP_SYNC_DISABLED`, true when it answered), so
// the toggle cannot disagree with the gate it controls. Reading the raw
// settings value here instead would mean re-implementing the absent-key default
// in the renderer, and two copies of a default drift.
const SYNC_SWITCH_ON_COPY = 'Team sync is on for this Mac. It can sign in to an organization and exchange captures with that organization’s other devices.';
const SYNC_SWITCH_OFF_COPY = 'Team sync is off for this Mac. Every cloud request is refused, so this Mac neither signs in to an organization nor exchanges captures with other devices.';
const SYNC_SWITCH_CAVEAT = 'Turning this on does not sign you in and does not make this Mac the device that publishes evidence — an owner designates that. It only decides whether this Mac may ask.';
const SYNC_SWITCH_LOCAL_COPY = 'Either way, everything already collected stays on this Mac and collection keeps running.';

// 2026-09-24 optimize-16 (item 61): when the main process REPORTS that this
// installation has no usable cloud configuration, the switch drew "on" beside
// a banner saying sync cannot reach the service. It now renders OFF-state and
// disabled, with the reason inline. The stored setting is NOT touched — the
// choice is kept and applies once the configuration is fixed. Same guard as
// `_blockers()`: only a reported fault counts (`configKnown === false` means
// nobody looked).

function _cloudUnusable(vm) {
  return vm.configKnown !== false && !!vm.config && vm.config.ok !== true;
}

function _syncSwitchSection(ctx, vm) {
  const unusable = _cloudUnusable(vm);
  const stored = vm.enabled !== false;
  const on = stored && !unusable;
  const busy = !!ctx.cloudIdentityBusy;
  // `data-on` carries the value the CLICK REQUESTS — the inverse of the current
  // state — exactly like the writer toggle below. A control that asked for its
  // own current state would be a control that does nothing. Kebab-case is not
  // needed for a single-word key, but the value is still the requested one.
  const control = unusable
    // No action and `disabled`: a switch that cannot change anything is not
    // offered as one. controls.js's toggle() has no disabled option, so the
    // attribute is added to its own markup here.
    ? toggle(false, { label: 'Team sync' }).replace('<button class="toggle', '<button disabled aria-disabled="true" class="toggle')
    : toggle(on, {
      action: 'identity-sync-switch',
      // Wave-4 bug 5: the switch carries the row's own label, so it announces as
      // "Team sync, switch, on" rather than a bare "switch, on".
      label: 'Team sync',
      dataAttrs: { on: on ? 'false' : 'true' },
    });
  const copy = unusable
    // The row names the cause; the banner above carries only the reason code, so
    // the fact is not printed twice.
    ? `This installation has no usable cloud configuration.${stored ? ' Your stored choice (on) is kept and applies once it is fixed.' : ' Off until it is fixed.'}`
    : (on ? SYNC_SWITCH_ON_COPY : SYNC_SWITCH_OFF_COPY);
  // Row anatomy: label + one sentence on the left, status word + switch on the
  // right; the two caveats live behind the row's ⓘ instead of as paragraphs.
  const statusWord = unusable ? 'Unavailable' : (on ? 'On' : 'Off');
  return `<div class="set-account-sync-switch-row" id="set-account-sync-switch"${busy ? ' data-busy="1"' : ''}>`
    + snRow({
      id: 'set-account-sync-switch-r',
      label: 'Team sync',
      help: copy,
      ctl: `<span class="sn-ctlword">${escapeHtml(statusWord)}</span>${control}`
        + infoTip(`${SYNC_SWITCH_CAVEAT} ${SYNC_SWITCH_LOCAL_COPY}`, { label: 'About team sync' }),
    })
    + '</div>';
}

// ── Sign-in ─────────────────────────────────────────────────────────────────
//
// Uncontrolled inputs, read once at submit. The password never round-trips
// through app state, so a re-render can never re-emit it into the DOM.
function _signInForm(ctx, vm) {
  const busy = ctx.cloudIdentityBusy === 'signin';
  const blockedByEncryption = vm.encryptionAvailable === false;
  const blockedByConfig = vm.config.ok !== true;
  const disabled = busy || blockedByEncryption || blockedByConfig;
  const dis = disabled ? 'disabled' : '';
  return '<div id="set-account-signin">'
    + snRow({
      id: 'set-account-signin-email',
      label: 'Email',
      help: 'Your Fanmetrics cloud account.',
      ctl: `<input id="${EMAIL_INPUT_ID}" class="ws-rename-input sn-txtf" type="email"`
        + ` autocomplete="username" spellcheck="false" placeholder="you@yourteam.com"`
        + ` aria-label="Cloud account email" ${dis} />`,
    })
    + snRow({
      id: 'set-account-signin-password',
      label: 'Password',
      ctl: `<input id="${PASSWORD_INPUT_ID}" class="ws-rename-input sn-txtf" type="password"`
        + ` autocomplete="current-password" aria-label="Cloud account password" ${dis} />`,
    })
    + snRow({
      id: 'set-account-signin-go',
      label: 'Cloud account',
      help: 'Signing in syncs this Mac with your organization.',
      ctl: `<button class="btn primary sm" data-action="identity-signin-submit" ${dis}>${icon('key', { size: 13 })} ${busy ? 'Signing in…' : 'Sign in'}</button>`,
    })
    + '</div>';
}

// ── Org chooser / bootstrap (R11) ───────────────────────────────────────────
//
// Three genuinely different situations, and the section says which one it is
// in rather than showing one blended form:
//
//   · exactly one membership  → confirm and bind this device to it
//   · more than one           → CHOOSE. Picking for the user would bind this
//                               Mac's evidence to the wrong tenant, and the
//                               main process refuses to guess for the same
//                               reason (`E_IDENTITY_ORG_UNRESOLVED`).
//   · none                    → offer to create one. Whether this account MAY
//                               create one is the CLOUD's decision (a bootstrap
//                               allowlist inside migration 0006), not something
//                               this view can know in advance — so the offer is
//                               made honestly and a refusal is rendered as a
//                               refusal, with its typed code.
function _membershipRow(m, busy) {
  const name = m.orgName || m.orgId || 'Organization';
  const roleBadge = m.role ? badge(m.role, 'muted') : '';
  return `
    <div class="row-flex between gap10 set-account-org-row">
      <div class="set-account-org-id">
        <div class="set-account-val">${escapeHtml(name)}</div>
        <div class="mono sm muted">${escapeHtml(m.orgId || '')}</div>
      </div>
      <div class="row-flex gap10">
        ${roleBadge}
        <button class="btn sm" data-action="identity-org-choose" data-org-id="${escapeHtml(m.orgId || '')}" ${busy ? 'disabled' : ''}>Use this organization</button>
      </div>
    </div>`;
}

// `variant` is 'first' (this account belongs nowhere yet) or 'additional' (it
// already belongs somewhere and is deliberately asking for ANOTHER org). The
// two differ only in lede copy and in which `data-action` the submit carries —
// the second intent must be distinguishable at the handler, because it is the
// one that sends `createNew: true`.
function _bootstrapForm(ctx, busy, variant = 'first') {
  const additional = variant === 'additional';
  const action = additional ? 'identity-bootstrap-new' : 'identity-bootstrap';
  const draft = typeof ctx.cloudOrgDraft === 'string' ? ctx.cloudOrgDraft : '';
  const code = ctx.cloudIdentityNotice ? ctx.cloudIdentityNotice.code : null;
  const refused = code === 'E_ORG_BOOTSTRAP_FORBIDDEN';
  // The cloud's other standing refusal for this intent: an account the server
  // considers already bootstrapped. Stated as a fact about the account, with
  // the form intact, for the same reason the forbidden branch keeps it.
  const alreadyHtml = code === 'E_ORG_ALREADY_BOOTSTRAPPED'
    ? quietNote('The cloud reports this account has already created an organization. Use one of the memberships above, or ask an owner to invite this account to the organization you meant.')
    : '';
  const lede = additional
    ? '<p class="muted sm">Creating another organization makes a separate tenant. This Mac would move to it, and evidence is never shared between organizations.</p>'
    : '<p class="muted sm">This account belongs to no organization yet. Creating one makes this Mac its first device.</p>';
  // The refusal is stated ONCE, plainly, above the form the cloud just
  // declined — and the form stays, because "your account is not allowed to
  // create an organization" is a fact about the account, not about the button,
  // and an owner who fixes the allowlist must be able to retry without
  // restarting the app.
  const refusalHtml = refused
    ? quietNote('This account is not permitted to create an organization on the cloud. Ask an owner to add it, or have them invite this account to an existing organization instead.')
    : '';
  // SUBMIT IS DISABLED ONLY WHILE BUSY — never on a blank draft. The name input
  // deliberately does NOT re-render on keystroke (uncontrolled caret; see the
  // `identity-org-name-input` handler), so a blank-draft `disabled` attribute
  // was painted once and never lifted: the owner typed a name and the button
  // stayed dead forever. Emptiness is enforced where it can actually be
  // observed — in the handler, which refuses a blank name with a visible notice
  // and never reaches the channel.
  return `
    ${refusalHtml}${alreadyHtml}
    ${lede}
    <div class="ws-field">
      <label for="set-account-org-name">Organization name</label>
      <div class="row-flex gap10">
        <input id="set-account-org-name" class="ws-rename-input" type="text" maxlength="120"
          data-action="identity-org-name-input" value="${escapeHtml(draft)}"
          autocomplete="off" spellcheck="false" placeholder="${escapeHtml(ORG_NAME_PLACEHOLDER)}"
          aria-label="Organization name" ${busy ? 'disabled' : ''} />
        <button class="btn ${additional ? '' : 'primary '}sm" data-action="${action}" ${busy ? 'disabled' : ''}>${busy ? 'Creating…' : 'Create organization'}</button>
      </div>
    </div>`;
}

// ── Redeem an invitation (D4) ────────────────────────────────────────────────
//
// A genuinely missing door until this unit: `identity:memberships` (below,
// `_chooserSection`) is scoped `status=eq.active` (electron/identity/
// cloud-rpc.js `listMemberships`) — a teammate who has been invited but has
// not yet redeemed the token has NO row there at all, so this account would
// otherwise land on `_chooserSection`'s zero-membership branch and see only
// "create a new organization", which is the wrong door for someone joining an
// existing team (SD-58/59: accounts are owner-created; a teammate does not
// bootstrap). This section is what actually turns the token into a
// membership row, via the same `invitation_accept` RPC the runbook's §4.4
// describes — see the import note above for why calling it from here adds no
// new IPC.
//
// Rendered whenever this account is signed in but not yet established
// (`!vm.established`), regardless of how many memberships it already has —
// an account can legitimately hold one membership and still be redeeming an
// unrelated invitation to a second organization.
function _inviteSection(ctx) {
  const busy = ctx.cloudIdentityBusy === 'invite';
  return section({
    id: 'set-account-invite',
    title: 'Enter an invitation',
    note: 'From an organization owner',
    body: `
      <p class="muted sm">If an owner already invited you to their organization, paste the token they gave you.</p>
      <div class="ws-field">
        <label for="${INVITE_TOKEN_INPUT_ID}">Invitation token</label>
        <input id="${INVITE_TOKEN_INPUT_ID}" class="ws-rename-input" type="text"
          autocomplete="off" spellcheck="false" placeholder="Paste the token here"
          aria-label="Invitation token" ${busy ? 'disabled' : ''} />
      </div>
      <div class="row-flex gap10 set-account-actions">
        <button class="btn sm" data-action="identity-invite-redeem" ${busy ? 'disabled' : ''}>${busy ? 'Joining…' : 'Join the organization'}</button>
      </div>`,
  });
}

function _chooserSection(ctx, memberships) {
  const busy = !!ctx.cloudIdentityBusy;
  const rows = Array.isArray(memberships) ? memberships : null;

  if (rows === null) {
    return section({
      id: 'set-account-org',
      title: 'Organization',
      body: quietNote('Checking which organizations this account belongs to…'),
    });
  }

  if (rows.length === 0) {
    return section({
      id: 'set-account-org',
      title: 'Organization',
      note: 'No membership',
      body: _bootstrapForm(ctx, busy),
    });
  }

  const lede = rows.length === 1
    ? '<p class="muted sm">Bind this Mac to your organization to start syncing.</p>'
    : '<p class="muted sm">This account belongs to more than one organization. Choose the one this Mac syncs with — the choice decides which tenant this device’s evidence belongs to.</p>';

  return section({
    id: 'set-account-org',
    title: 'Organization',
    note: rows.length === 1 ? 'One membership' : `${rows.length} memberships`,
    body: `${lede}${_rows(rows.map((m) => _membershipRow(m, busy)).join(''))}
      <div class="set-account-org-new">
        <div class="set-account-val sm">Create a new organization instead</div>
        ${_bootstrapForm(ctx, busy, 'additional')}
      </div>`,
  });
}

// The device's sub-line in words (1.6 Team hierarchy, w1ai-b 2026-09-25): the
// platform named the way the owner says it, in the UI face. The raw install id
// is not printed (it was a mono UUID nobody reads); it stays on the row as a
// tooltip for a support conversation.
const PLATFORM_NAMES = Object.freeze({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' });
function _devicePlatformLine(d) {
  const p = d && d.platform ? String(d.platform) : '';
  if (!p) return '';
  const id = d.installId || d.deviceRowId || '';
  const title = id ? ` title="${escapeHtml(`Install ${id}`)}"` : '';
  return `<div class="sm muted"${title}>${escapeHtml(PLATFORM_NAMES[p] || p)}</div>`;
}

// ── Device roster + the writer designation (R10) ────────────────────────────
//
// The CLOUD is the single writer authority. This surface drives the dedicated
// identity channel and then re-reads; it never writes the local designation
// itself, and it never claims a designation the cloud has not confirmed.
function _deviceRow(d, vm, busy) {
  const isSelf = !!(d.installId && vm.installId && d.installId === vm.installId);
  const label = d.deviceLabel || 'Unnamed device';
  const revoked = !!d.revokedAt;
  const marks = [
    isSelf ? badge('This Mac', 'accent') : '',
    revoked ? badge('Removed', 'error') : '',
  ].filter(Boolean).join('');
  // KEBAB-CASE KEYS, DELIBERATELY. `dataAttrs` emits `data-<key>` verbatim, and
  // HTML lower-cases attribute names — so a camelCase key would ship
  // `data-devicerowid`, whose `dataset` property is `devicerowid`, and the
  // handler's `dataset.deviceRowId` read would be `undefined` forever. A
  // silently dead control, which is exactly what this screen may not have.
  //
  // `data-on` carries the value the CLICK REQUESTS — the inverse of the current
  // state. A toggle that asked for its own current state would be a control
  // that does nothing.
  const control = revoked
    ? '<span class="muted sm">Removed</span>'
    : toggle(d.isWriter, {
      action: 'identity-writer-toggle',
      // Wave-4 bug 5: one switch per DEVICE row, so the name has to carry the
      // device — four rows announcing "switch, off" name nothing at all.
      label: `Evidence writer — ${label}`,
      dataAttrs: { 'device-row-id': d.deviceRowId, on: d.isWriter ? 'false' : 'true' },
    });
  return `
    <div class="row-flex between gap10 set-account-device-row"${busy ? ' data-busy="1"' : ''}>
      <div class="set-account-device-id">
        <div class="set-account-val"><span class="set-account-label">${escapeHtml(label)}</span>${marks}</div>
        ${_devicePlatformLine(d)}
      </div>
      <div class="row-flex gap10">
        <span class="muted sm">${d.isWriter ? 'Evidence writer' : 'Pull only'}</span>
        ${control}
      </div>
    </div>`;
}

// WHAT THIS ACCOUNT MAY ACTUALLY READ OF THE ROSTER (0003
// `devices_select_member`): `is_entitled(org_id) AND (user_id = auth.uid() OR
// is_org_admin(org_id))`. An owner or admin sees every device in the org; every
// other member sees only their OWN. This surface used to speak as though the
// list were always org-wide — "the cloud reports no devices for this
// organization", "exactly one device publishes evidence" — which for a manager
// is a statement about rows the cloud never sent.
//
// The role comes from `identity:memberships`, which is the SERVER's own answer
// about this caller, not a client re-derivation of the policy.
const ORG_WIDE_ROSTER_ROLES = Object.freeze(['owner', 'admin']);

function _rosterIsOrgWide(ctx, vm, devices) {
  // Direct proof beats inference: a row owned by somebody else can only have
  // been returned to an owner or admin.
  const selfUid = vm && vm.uid;
  if (Array.isArray(devices) && devices.some((d) => d && d.userId && selfUid && d.userId !== selfUid)) {
    return true;
  }
  const memberships = Array.isArray(ctx.cloudMemberships) ? ctx.cloudMemberships : null;
  if (!memberships) return null; // role unread — claim neither scope
  const mine = memberships.find((m) => m && m.orgId && vm && m.orgId === vm.orgId) || null;
  if (!mine || typeof mine.role !== 'string' || mine.role === '') return null;
  return ORG_WIDE_ROSTER_ROLES.includes(mine.role);
}

const ROSTER_SELF_SCOPED_NOTE = 'The cloud returns other members’ devices only to an owner or admin, so this list is your own Macs. The organization may have others — including the one that publishes evidence — that this account cannot see.';
const ROSTER_SCOPE_UNKNOWN_NOTE = 'This Mac could not read its own role in the organization, so it cannot tell whether this is the whole roster or only your own Macs.';

function _devicesSection(ctx, vm) {
  const busy = !!ctx.cloudIdentityBusy;
  const devices = Array.isArray(ctx.cloudDevices) ? ctx.cloudDevices : null;
  const control = `<button class="btn sm" data-action="identity-refresh" ${busy ? 'disabled' : ''}>${icon('refresh', { size: 13 })} Refresh</button>`;

  if (devices === null) {
    return section({
      id: 'set-account-devices',
      title: 'Devices',
      control,
      body: quietNote('The device roster has not been read from the cloud yet.'),
    });
  }

  const orgWide = _rosterIsOrgWide(ctx, vm, devices);
  const scopeNote = orgWide === true
    ? ''
    : quietNote(orgWide === false ? ROSTER_SELF_SCOPED_NOTE : ROSTER_SCOPE_UNKNOWN_NOTE);

  if (devices.length === 0) {
    // "No devices for this organization" is only sayable when this account may
    // see the organization's devices. Otherwise the true statement is the
    // narrower one.
    return section({
      id: 'set-account-devices',
      title: 'Devices',
      control,
      body: quietNote(orgWide === true
        ? 'The cloud reports no devices for this organization.'
        : 'The cloud reports no devices for this account.') + scopeNote,
    });
  }
  return section({
    id: 'set-account-devices',
    title: 'Devices',
    control,
    body: `
      <p class="muted sm">Exactly one device publishes evidence for the organization; every device receives it. Turning a device on turns the previous one off.</p>
      ${_rows(devices.map((d) => _deviceRow(d, vm, busy)).join(''))}
      ${scopeNote}`,
  });
}

// ── GW-3: the membership this Mac is bound to is GONE ───────────────────────
//
// Observed in the live app (GUI walkthrough 2026-08-10, step 8). After an owner
// removed a teammate, her Account section still read:
//
//     Cloud account                     Connected
//     Signed in as                      zoe@…
//     Organization                      4dc9d674-…      (the raw uuid: the org
//                                                        NAME is gone because
//                                                        the membership is)
//     Evidence role                     Pull only
//     Devices — "The cloud reports no devices for this account."
//
// "Connected" is the word the screen chose for a Mac the organization had just
// ejected, and the disappearance of the org's name — the one visible symptom —
// reads as a rendering quirk rather than as the fact it is.
//
// The evidence needed to say the true thing was already in hand and needed no
// new server call: `identity:memberships` answered SUCCESSFULLY with a list
// that does not contain `vm.orgId`, while the local identity entry is still
// bound to it. That pair means the membership was withdrawn.
//
// THE ASYMMETRY IS LOAD-BEARING. `ctx.cloudMemberships === null` means the read
// did not happen or did not come back, and that must NEVER render as a
// revocation: the 1.0.2 sync diagnosis records precisely that defect — a client
// that mapped an unanswered membership query onto E_TEAM_REVOKED and told
// people they had been removed when the network had blinked. So this predicate
// requires an ARRAY (a real answer) before it will conclude anything.
function _membershipLost(vm, memberships) {
  return !!(vm
    && vm.established === true
    && vm.orgId
    && Array.isArray(memberships)
    && !memberships.some((m) => m && m.orgId === vm.orgId));
}

function _membershipLostBanner() {
  return `
    <div class="reset-banner warn" role="status">
      <span class="reset-banner-text">This Mac is still bound to an organization that the cloud no longer lists for this account — the membership was removed, or its access was withdrawn. This Mac exchanges nothing with that organization until an owner invites this address again. Everything already collected stays on this Mac.</span>
    </div>`;
}

function _membershipLostSection() {
  return section({
    id: 'set-account-devices',
    title: 'Devices',
    body: guidedEmpty({
      iconName: 'key',
      title: 'There is no roster to show',
      body: 'The organization’s device roster is only readable by a current member, so this Mac cannot show one. Sign in as a different account, or ask an owner to invite this address again — then refresh.',
      ctaLabel: 'Refresh',
      ctaAction: 'identity-refresh',
    }),
  });
}

// "This Mac" in words: the roster's label for this install when the cloud has
// sent the roster, else the short form of the device id. The full UUID and the
// install id were two mono rows (1.6 Team hierarchy, w1ai-b 2026-09-25).
function _thisMacLabel(ctx, vm) {
  const devices = Array.isArray(ctx && ctx.cloudDevices) ? ctx.cloudDevices : [];
  const self = devices.find((d) => d && d.installId && vm.installId && d.installId === vm.installId);
  const short = vm.deviceId ? String(vm.deviceId).slice(0, 8) : '';
  if (self && self.deviceLabel) return short ? `${self.deviceLabel} · id ${short}` : String(self.deviceLabel);
  return short ? `id ${short}` : '';
}

// ── The signed-in / established summary ─────────────────────────────────────
function _identitySection(ctx, vm, memberships) {
  const busy = !!ctx.cloudIdentityBusy;
  const writerBadge = vm.isWriter ? badge('Evidence writer', 'success') : badge('Pull only', 'muted');
  const legacy = vm.legacySessionPresent
    ? `<div class="row-flex between gap10 set-account-row">
         <span class="muted sm">A superseded pairing record from the previous relay is still stored on this Mac.</span>
         <button class="btn sm" data-action="identity-legacy-clear" ${busy ? 'disabled' : ''}>Remove it</button>
       </div>`
    : '';
  return section({
    id: 'set-account-identity',
    title: 'Cloud account',
    // GW-3: "Connected" is a claim about the ORGANIZATION, not about the
    // session. It may not be made once the cloud has said this account is not
    // a member of the org this Mac is bound to.
    note: _membershipLost(vm, memberships)
      ? 'Access removed'
      : (vm.established ? 'Connected' : 'Signed in'),
    control: `<button class="btn sm" data-action="identity-signout" ${busy ? 'disabled' : ''}>Sign out</button>`,
    body: _rows(`
      ${_detailRow('Signed in as', vm.email || '', { missing: 'Unknown account' })}
      ${_detailRow('Organization', _orgLabel(vm, memberships), { missing: 'Not bound yet' })}
      ${_detailRow('This Mac', _thisMacLabel(ctx, vm), { missing: 'No device identity' })}
      <div class="row-flex between gap10 set-account-row">
        <span class="muted sm">Evidence role</span>
        <span>${writerBadge}</span>
      </div>
      ${legacy}`),
  });
}

// ── Structural refusals ─────────────────────────────────────────────────────
function _blockers(vm) {
  let out = '';
  if (vm.encryptionAvailable === false) {
    out += `
      <div class="reset-banner error" role="status">
        <span class="reset-banner-text">Cloud sign-in needs OS-backed encryption before an account can be stored on this Mac. Unlock your login keychain to continue.</span>
      </div>`;
  }
  // FU-SY-6 verification round: only claim a configuration fault when the main
  // process actually REPORTED one. `configKnown === false` means the describe
  // call never returned a verdict (no bridge, switched off, or a failed read),
  // and rendering "no usable cloud configuration" from that is a confident
  // diagnosis of something nobody looked at.
  if (vm.configKnown !== false && vm.config.ok !== true) {
    // The reason is the config authority's own typed token. Naming it is what
    // makes "nothing happens when I sign in" diagnosable instead of mysterious.
    out += `
      <div class="reset-banner error" role="status">
        <span class="reset-banner-text">Sign-in is unavailable on this installation.<span class="mono sm muted"> · reason: ${escapeHtml(vm.config.reason || 'missing')}</span></span>
      </div>`;
  }
  return out;
}

// ── Main render ─────────────────────────────────────────────────────────────
//
// `state` is the shared app state; `ctx` is the built render context. This
// section reads its own VM fields from CTX (the settings screen threads them in
// its registerScreen render lambda and declares them in `ctxKeys`), so an
// undeclared read fails the screen-ctx contract test instead of silently
// rendering a dead control.
export function renderSettingsAccount(_state, ctx = {}) {
  const vm = ctx.cloudIdentity || null;

  // Not loaded yet — the loader runs on section entry, so this is the pre-fetch
  // instant, not an error.
  if (!vm) {
    return section({
      id: 'set-account',
      title: 'Account',
      body: quietNote('Reading this Mac’s cloud identity…'),
    });
  }

  if (vm.available === false) {
    return section({
      id: 'set-account',
      title: 'Account',
      body: guidedEmpty({
        iconName: 'key',
        title: 'Cloud sync is not available in this build',
        body: 'This build has no cloud identity surface, so this Mac cannot sign in to an organization or share captures with other devices.',
      }),
    });
  }

  // FU-SY-6 — IN-APP SYNC IS SWITCHED OFF ON THIS MAC.
  //
  // A separate branch from `available === false` on purpose. That one says the
  // build has no cloud identity surface at all; this one says the surface is
  // here and the owner has not turned it on. Showing the sign-in form would be
  // the worse failure: every credential typed into it would be refused by the
  // main process, and the form would be teaching the owner that the problem is
  // their password.
  //
  // So: no sign-in controls, no org chooser, no device roster — nothing that
  // implies an action which cannot succeed. Just the true statement.
  //
  // 1.0.2 — AND THE ONE CONTROL THAT CAN CHANGE IT. Before this build the
  // branch was a dead end: it named a switch the owner could only reach by
  // editing a JSON file by hand. The switch section renders FIRST, so the very
  // first thing on a switched-off Account surface is the thing that turns it
  // on; the guided empty below still explains what "off" means and still shows
  // no control that could not succeed.
  if (vm.enabled === false) {
    const detail = (vm.disabledReason && typeof vm.disabledReason.message === 'string')
      ? vm.disabledReason.message
      : 'In-app sync is turned off on this Mac.';
    return `${_notice(ctx)}${_syncSwitchSection(ctx, vm)}` + section({
      id: 'set-account',
      title: 'Account',
      body: guidedEmpty({
        iconName: 'key',
        title: 'In-app sync is turned off',
        body: `${detail} This Mac keeps collecting and storing everything locally; it neither signs in to an organization nor exchanges captures with other devices while the switch is off.`,
      }),
    });
  }

  // FU-SY-6 verification round — THE READ FAILED, and that is its own state.
  //
  // Previously this fell through to the signed-out branch carrying an inherited
  // `config: { ok:false, reason:'missing' }`, so a transient IPC failure showed
  // a sign-in form under a banner confidently blaming the installation's cloud
  // configuration. Two untruths at once: the config was never read, and the
  // form could not have worked anyway. Say what happened, name the code, and
  // offer the one action that can help — try again.
  if (vm.loadError) {
    return section({
      id: 'set-account',
      title: 'Account',
      body: guidedEmpty({
        iconName: 'key',
        title: 'Could not read this Mac’s cloud identity',
        body: `${vm.loadError.message || 'The identity operation failed.'} Nothing has changed on this Mac.`,
        // `identity-refresh` is the existing, registered re-read action — a NEW
        // action name here would be a dead control, which is the exact defect
        // this branch exists to stop showing.
        ctaLabel: 'Try again',
        ctaAction: 'identity-refresh',
      }) + `<div class="mono sm muted">${escapeHtml(vm.loadError.code || 'E_IDENTITY_FAILED')}</div>`,
    });
  }

  const notice = _notice(ctx);
  const blockers = _blockers(vm);
  // The kill switch stays reachable from every ENABLED state, not only from the
  // off one. A switch you can turn on and then cannot find again is not a kill
  // switch; it is a one-way door.
  const sw = _syncSwitchSection(ctx, vm);

  if (!vm.signedIn) {
    return `${notice}${blockers}${sw}${_signInForm(ctx, vm)}`;
  }

  const memberships = Array.isArray(ctx.cloudMemberships) ? ctx.cloudMemberships : null;

  if (!vm.established) {
    return `${notice}${blockers}${sw}${_identitySection(ctx, vm, memberships)}${_inviteSection(ctx)}${_chooserSection(ctx, memberships)}`;
  }

  // GW-3: established, and the cloud says this account is not a member of the
  // org this Mac is bound to. The device roster below would render "the cloud
  // reports no devices for this account" — true, unremarkable, and the wrong
  // sentence entirely.
  if (_membershipLost(vm, memberships)) {
    return `${notice}${blockers}${_membershipLostBanner()}${sw}${_identitySection(ctx, vm, memberships)}${_membershipLostSection()}`;
  }

  return `${notice}${blockers}${sw}${_identitySection(ctx, vm, memberships)}${_devicesSection(ctx, vm)}`;
}

// ═══════════════════════════════════════════════════════════════════════════
// Actions
// ═══════════════════════════════════════════════════════════════════════════

function _rerender(ctx) {
  if (typeof ctx._render === 'function') ctx._render();
}

function _setNotice(ctx, kind, text, code = null) {
  ctx.cloudIdentityNotice = { kind, text, code };
}

function _failNotice(ctx, res, fallback) {
  _setNotice(ctx, 'error', (res && res.message) || fallback, (res && res.code) || null);
}

/**
 * Re-read everything the section renders, in dependency order.
 *
 * The VM first (it decides which of the two later reads are meaningful at all),
 * then memberships if signed in, then the device roster if an identity is
 * established. A refusal on a LATER read leaves the earlier answers intact —
 * a failed roster fetch must not blank out the account the user can see is
 * signed in.
 */
export async function reloadIdentity(ctx) {
  const vm = await loadIdentityVM();
  ctx.cloudIdentity = vm;

  if (!vm.signedIn) {
    ctx.cloudMemberships = null;
    ctx.cloudDevices = null;
    return;
  }

  const memberships = await loadMemberships();
  if (memberships.ok) {
    // The bootstrap field is NOT seeded. There is no organization name this
    // build could seed it with that would not be a guess about the user's
    // tenant, and a pre-filled name one Enter away from creating a real org is
    // exactly the wrong default.
    ctx.cloudMemberships = memberships.memberships;
  } else if (ctx.cloudMemberships === undefined) {
    ctx.cloudMemberships = null;
  }

  if (!vm.established) {
    ctx.cloudDevices = null;
    return;
  }

  const devices = await loadDevices();
  if (devices.ok) ctx.cloudDevices = devices.devices;
}

// Run one identity command with the shared busy/notice/reload choreography.
// Every command in this section refreshes from the main process afterwards —
// including the failing ones, because a refusal can still have changed part of
// the world (an enrolment that succeeded before a designation refused, say) and
// a stale VM would then be lying.
async function _command(ctx, busyKey, run) {
  if (ctx.cloudIdentityBusy) return;
  ctx.cloudIdentityBusy = busyKey;
  ctx.cloudIdentityNotice = null;
  _rerender(ctx);
  try {
    await run();
  } catch (err) {
    // The adapter turns every refusal into a value, so reaching here means
    // something genuinely unexpected broke. Say so rather than leaving the
    // section frozen mid-operation with no explanation.
    _setNotice(ctx, 'error', (err && err.message) || 'The identity operation failed.');
  } finally {
    ctx.cloudIdentityBusy = false;
    await reloadIdentity(ctx);
    _rerender(ctx);
  }
}

export const accountActions = {
  'identity-notice-dismiss': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.cloudIdentityNotice = null;
    _rerender(ctx);
  },

  // THE MASTER SWITCH. Writes ONE strictly-boolean setting through the
  // validated patch channel (via the adapter — no view file touches
  // `window.api`), then re-reads the identity VM through the SAME `_command`
  // choreography every other control here uses. The re-read is what makes the
  // control honest: the new `enabled` value comes back from the main process's
  // own gate, so the toggle can never show a state the gate does not agree
  // with, and a refused write leaves the toggle exactly where it was.
  'identity-sync-switch': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    // `data-on` is the value the click REQUESTS, rendered as the inverse of the
    // current state. Read strictly: anything other than the literal 'true'
    // string is a request to turn the switch OFF, which is the safe direction
    // for a malformed attribute to fall.
    const data = (target && target.dataset) ? target.dataset : {};
    const on = data.on === 'true';
    await _command(ctx, 'sync-switch', async () => {
      const res = await apiSetInappSyncEnabled(on);
      if (!res.ok) {
        _failNotice(ctx, res, on
          ? 'Could not turn team sync on for this Mac.'
          : 'Could not turn team sync off for this Mac.');
        return;
      }
      _setNotice(ctx, 'success', on
        ? 'Team sync is on for this Mac. Sign in below to connect it to an organization.'
        : 'Team sync is off for this Mac. Nothing is exchanged with the cloud.');
    });
  },

  'identity-signin-submit': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const doc = (typeof document !== 'undefined') ? document : null;
    const emailEl = doc ? doc.getElementById(EMAIL_INPUT_ID) : null;
    const pwEl = doc ? doc.getElementById(PASSWORD_INPUT_ID) : null;
    const email = (emailEl && typeof emailEl.value === 'string') ? emailEl.value.trim() : '';
    const password = (pwEl && typeof pwEl.value === 'string') ? pwEl.value : '';
    if (!email || !password) {
      _setNotice(ctx, 'error', 'Enter the email and password of your cloud account.');
      _rerender(ctx);
      return;
    }
    await _command(ctx, 'signin', async () => {
      const res = await apiSignIn({ email, password });
      // The password is cleared the instant the call resolves, on every path.
      // It was never in app state, so this is the only copy that existed.
      if (pwEl) pwEl.value = '';
      if (!res.ok) {
        _failNotice(ctx, res, 'Sign-in failed. Check the email and password.');
        return;
      }
      _setNotice(ctx, 'success', 'Signed in.');
    });
  },

  // Redeem an invitation token into a real membership row (D4). The token is
  // read off an uncontrolled input at submit and cleared the instant the call
  // resolves — same discipline as the sign-in password field above — and it
  // is never written to `ctx`. On success this only adds a membership; it
  // does not bind THIS Mac to it. `_command`'s own `reloadIdentity` re-reads
  // memberships immediately after, so `_chooserSection`'s "Use this
  // organization" row for the newly joined org appears on the very next
  // paint with no separate refresh step.
  'identity-invite-redeem': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const doc = (typeof document !== 'undefined') ? document : null;
    const tokenEl = doc ? doc.getElementById(INVITE_TOKEN_INPUT_ID) : null;
    const token = (tokenEl && typeof tokenEl.value === 'string') ? tokenEl.value.trim() : '';
    if (!token) {
      _setNotice(ctx, 'error', 'Paste the invitation token first.');
      _rerender(ctx);
      return;
    }
    await _command(ctx, 'invite', async () => {
      const res = await apiAcceptInvitation({ token });
      if (tokenEl) tokenEl.value = '';
      if (!res.ok) {
        _failNotice(ctx, res, 'Could not join that organization. Check the token.');
        return;
      }
      _setNotice(ctx, 'success', 'Invitation accepted. Choose the organization below to connect this Mac.');
    });
  },

  'identity-signout': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    await _command(ctx, 'signout', async () => {
      const res = await apiSignOut();
      if (!res.ok) {
        _failNotice(ctx, res, 'Could not sign out.');
        return;
      }
      ctx.cloudOrgDraft = '';
      _setNotice(ctx, 'success', 'Signed out.');
    });
  },

  'identity-refresh': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    await _command(ctx, 'refresh', async () => { /* the reload IS the command */ });
  },

  'identity-org-name-input': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return;
    // No re-render: this is an uncontrolled-caret input, and repainting it on
    // every keystroke would reset the cursor mid-word.
    ctx.cloudOrgDraft = (target && typeof target.value === 'string') ? target.value : '';
  },

  // Bind this device to an EXISTING membership. The org id comes from the
  // membership row the cloud itself returned, never from anything typed.
  'identity-org-choose': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const orgId = (target && target.dataset) ? target.dataset.orgId : '';
    if (!orgId) return;
    await _command(ctx, 'establish', async () => {
      const res = await apiEstablish({ orgId });
      if (!res.ok) {
        _failNotice(ctx, res, 'Could not connect this Mac to that organization.');
        return;
      }
      _setNotice(ctx, 'success', res.changed
        ? 'This Mac is connected to the organization.'
        : 'This Mac was already connected.');
    });
  },

  // Create the organization. Whether this account MAY is the cloud's call.
  'identity-bootstrap': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const orgName = (typeof ctx.cloudOrgDraft === 'string' ? ctx.cloudOrgDraft : '').trim();
    if (!orgName) {
      _setNotice(ctx, 'error', 'Enter a name for the organization.');
      _rerender(ctx);
      return;
    }
    await _command(ctx, 'establish', async () => {
      const res = await apiEstablish({ orgName });
      if (!res.ok) {
        _failNotice(ctx, res, 'Could not create the organization.');
        return;
      }
      _setNotice(ctx, 'success', 'Organization created and this Mac enrolled.');
    });
  },

  // Create ANOTHER organization from an account that already belongs to one.
  // The intent is explicit on the wire (`createNew: true`) rather than inferred
  // from the absence of an orgId, so the cloud can refuse it as a refusal
  // (`E_ORG_ALREADY_BOOTSTRAPPED`) instead of silently re-pinning the existing
  // membership — a silent wrong-tenant bind is the failure this screen exists
  // to prevent.
  'identity-bootstrap-new': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const orgName = (typeof ctx.cloudOrgDraft === 'string' ? ctx.cloudOrgDraft : '').trim();
    if (!orgName) {
      _setNotice(ctx, 'error', 'Enter a name for the organization.');
      _rerender(ctx);
      return;
    }
    await _command(ctx, 'establish', async () => {
      const res = await apiEstablish({ orgName, createNew: true });
      if (!res.ok) {
        _failNotice(ctx, res, 'Could not create the organization.');
        return;
      }
      _setNotice(ctx, 'success', 'Organization created and this Mac enrolled.');
    });
  },

  // The writer designation. The cloud decides; the main process refreshes the
  // local derived cache from the cloud's answer. This handler does neither —
  // it asks, then re-reads.
  'identity-writer-toggle': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const data = (target && target.dataset) ? target.dataset : {};
    const deviceRowId = data.deviceRowId || '';
    if (!deviceRowId) return;
    const on = data.on === 'true';
    await _command(ctx, 'writer', async () => {
      const res = await apiSetWriter({ deviceRowId, on });
      if (!res.ok) {
        _failNotice(ctx, res, on
          ? 'Could not make that device the evidence writer.'
          : 'Could not clear that device’s evidence-writer designation.');
        return;
      }
      // FU-BOOT: the publish before the move failed or timed out, so this
      // Mac's newest captures are held here. Said, never a plain success.
      if (handoffPublishFailed(res.handoffPublish)) {
        _setNotice(ctx, 'info', `${on ? 'That device is now the evidence writer.' : 'That device no longer publishes evidence.'} ${HANDOFF_HELD_TEXT}`,
          res.handoffPublish.code || (res.handoffPublish.status === 'timeout' ? 'timeout' : null));
        return;
      }
      _setNotice(ctx, 'success', on
        ? 'That device is now the evidence writer.'
        : 'That device no longer publishes evidence.');
    });
  },

  'identity-legacy-clear': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    await _command(ctx, 'migrate', async () => {
      const res = await apiFinalizeLegacy();
      if (!res.ok) {
        _failNotice(ctx, res, 'Could not remove the superseded pairing record.');
        return;
      }
      if (res.legacyDeleted) {
        _setNotice(ctx, 'success', 'The superseded pairing record was removed.');
      } else if (res.legacyPresent) {
        // The main process refuses to delete it until a sync cycle has genuinely
        // completed a half — a complete-looking identity is not the same as a
        // working one. Saying which of the two is missing is the whole point; a
        // silent no-op here would read as success, and naming the wrong
        // precondition would send the owner to fix something that is already
        // fine.
        _setNotice(ctx, 'error',
          'The pairing record was kept: this Mac has not completed a cloud sync yet. Run Sync now, then try again.',
          res.reason || null);
      } else {
        _setNotice(ctx, 'info', 'There was no pairing record left to remove.');
      }
    });
  },
};

export { ORG_NAME_PLACEHOLDER };
