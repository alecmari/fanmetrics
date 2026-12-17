// screens/settings/sections/team.js — SETTINGS §4, TEAM & DEVICES.
//
// ── WHY THIS FILE WAS REWRITTEN ────────────────────────────────────────────
// Until this build the section rendered ONE card that said, in the product's
// own voice, that working with other people was not available yet, that this
// app runs on one Mac, and that pairing / sharing / revoking / recovery would
// all arrive together because none of it was safe to ship by halves.
//
// Every one of those sentences was true when it was written. NONE of them is
// true in this build. The coworker alpha ships here: a teammate redeems an
// invitation from Settings › Account, the first-run card tells a new user to
// enter theirs, and the workspace transfer door is live on Settings ›
// Workspace. The one thing the OWNER could not do anywhere in the product was
// ISSUE the invitation those surfaces exist to consume — the control lived on
// a screen whose route is not registered.
//
// So this is not a new capability. The issue path is already live and already
// tested end to end; this file draws the door to it, on the section the rail
// can actually reach. Nothing here adds a channel, a handler or an
// orchestrator: `issueInvitation` / `revokeInvitation` are plain function
// imports from the KEEP-DORMANT Data › Team surface's adapter, exactly the way
// Settings › Account imports `acceptInvitation` from the same file.
//
// A surface that denies a feature the same build ships is worse than a missing
// surface: the missing one leaves the owner looking, and the denial makes them
// stop.
//
// ── THE COPY CEREMONY, AND THE CELL THAT ENFORCES IT ───────────────────────
// The invitation token is the ONLY bearer secret this app ever hands back to
// the renderer. The database keeps a hash and cannot re-issue it, so the one
// copy that will ever exist is the one this screen shows. That places three
// obligations on this file, and each has a mechanism rather than a promise:
//
//   1. IT IS NEVER STORED. The token does not go on `state`, does not go on
//      the chassis view model, and never reaches this Mac's stored
//      preferences. It lives in `_tokenCell` below — a module-private variable
//      that renders only PEEK at. Every render prints it while the invitation is
//      on screen; a successful copy, a revoke, a new invitation or re-entering
//      the section empties it, and the panel then says so.
//   2. IT IS NEVER METADATA. It is written into element TEXT and nowhere else
//      — no attribute, no title, no aria label, no toast, no console line. The
//      copy control reads it back out of that element, the same discipline
//      Settings › Account uses for the sign-in password it also refuses to put
//      in state.
//   3. IT DOES NOT SURVIVE LEAVING. `loadTeamSection()` empties the cell on
//      every entry to this section, so navigating away and back cannot re-show
//      a secret the owner has already been told is gone.
//
// ── WHAT THIS SECTION STILL REFUSES TO CLAIM ──────────────────────────────
// Whether this account may invite anyone is THE DATABASE'S decision, not this
// screen's. There is no client-side permission guess here and there must never
// be one: the form renders whenever this Mac is connected to an organization,
// and a refusal comes back typed and is printed as what it is. A UI that
// hides the control from a non-admin is a UI that has to duplicate the
// server's policy, and the two copies drift.
//
// The one exception (release 18, owner brief): "Streaming captures on this
// Mac" is a per-Mac setting rather than a server call. It is offered to an
// owner, admin or manager (mirroring sync_authz.is_streaming_role); the server
// still refuses a capture lease to any other role. Receiving the team's
// numbers needs no switch (release 18 fix round 3).

import { escapeHtml } from '../../../lib.js';
// `nw()` for the values that must not break across a line; every sentence this
// file hands to `row()`/`panel()` is escaped by those primitives' own `pr()`,
// which is why one is imported here and the other is not.
import { nw } from '../../../adapters/_shared/format.js';
import { registerRouteActions } from '../../../core/events.js';
import { showToast, confirmModal } from '../../../core/toast.js';
import { loadIdentityVM } from '../../../adapters/identity-adapter.js';
import { neverConfiguredState, sectionErrorState, loadingState } from '../../../components/absence.js';
import {
  issueInvitation,
  revokeInvitation,
  ACTIVE_EXISTS_NO_TARGET_COPY,
} from '../../data/team/cloud-adapter.js';
import { row, panel, btn, txtf, sel, SCOPE_TEAM, SCOPE_MAC } from '../row.js';
import { capFirst } from '../../../lib/text-case.js';
// PLAN-TEAM-SYNC U9: the owner-only "Publish streaming history to the team".
import { renderSeedPanel, loadSeedSection } from './team-seed.js';
import { toggle } from '../../../components/controls.js';
import {
  QUIT_REOPEN_WORDS, NOT_CONNECTED_WORDS, SYNC_OFF_LABEL, RESTART_CONFIRM,
  ROLE_NOT_ALLOWED_LABEL, ROLE_NOT_ALLOWED_WORDS, canEnableStreamingCapture,
  roleOnThisMac, teamCaptureEligible, teamCaptureSwitchVisible, teamCaptureSwitchView, teamCaptureCopy,
  loadTeamCaptureSwitch, setTeamCaptureSetting, canRelaunch, relaunchApp,
  CUTOVER_WAIT_LABEL, cutoverWaitWords,
} from './team-capture-switch.js';

// The element the token is printed into (the cell above is the only other
// place it exists).
const TOKEN_TEXT_ID = 'sn-team-invite-token';

/**
 * THE INVITABLE ROLES, and `owner` is not one of them.
 *
 * This list is the renderer's mirror of the server's own `INVITABLE_ROLES`
 * (electron/v2/team/orchestrator.js) — the live role vocabulary minus `owner`.
 * An owner is minted when the organization is created and is NEVER invited;
 * the database refuses `owner` outright, so offering it here could only ever
 * produce a refusal the owner did not need to see.
 *
 * The empty first option is not a default — it is the ABSENCE of one. There is
 * no role this build may pick on the owner's behalf, so the control asks and
 * the handler refuses an empty answer with the server's own wording.
 */
export const INVITE_ROLES = Object.freeze(['admin', 'manager', 'artist', 'viewer']);

const ROLE_LABELS = Object.freeze({
  admin: 'Admin',
  manager: 'Manager',
  artist: 'Artist',
  viewer: 'Viewer',
});

const ROLE_OPTIONS = Object.freeze([{ value: '', label: 'Choose a role…' }].concat(
  INVITE_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] })),
));

function roleLabel(role) {
  if (typeof role !== 'string' || role === '') return null;
  return ROLE_LABELS[role] || capFirst(role);
}

// ── The one-time token cell ─────────────────────────────────────────────────
//
// Deliberately NOT screen state. `state.settingsChassis.team` carries the
// invitation's non-secret facts (who, which role, when it expires) so the
// panel stays readable across re-renders; the secret itself lives only here
// and only until it is copied, dismissed (revoke / new invite) or the section
// is left.

let _tokenCell = null;

function stashToken(token) {
  _tokenCell = (typeof token === 'string' && token !== '') ? token : null;
}

/**
 * Read the token WITHOUT consuming it. Rendering must not be what ends the
 * ceremony: a background repaint (the activity tick re-renders the whole route
 * during any capture or sync) used to take the only copy off the screen before
 * the owner had read it (xss-b-r1-2). The cell is emptied by the acts that end
 * the ceremony instead: a successful copy, issuing a new invitation, revoking,
 * or entering the section again.
 */
function peekToken() {
  return _tokenCell;
}

/** Drop the token unread — leaving the section, or issuing a new one. */
export function clearIssuedToken() {
  _tokenCell = null;
}

// ── Small local helpers ─────────────────────────────────────────────────────

const MONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * An expiry as a whole moment, in UTC — the register every stamp on this
 * surface already uses. An unparseable value returns null and the caller says
 * nothing rather than printing a guess: an invitation whose expiry this build
 * cannot read is an invitation whose expiry the owner must not be told.
 */
function expiryText(iso) {
  if (typeof iso !== 'string' || iso === '') return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p2 = (n) => String(n).padStart(2, '0');
  return `${MONS[d.getUTCMonth()]} ${d.getUTCDate()} ${d.getUTCFullYear()}, `
    + `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} UTC`;
}

function teamState(vm) {
  const t = (vm && vm.team && typeof vm.team === 'object') ? vm.team : null;
  if (!t) return null;
  return {
    identity: (t.identity && typeof t.identity === 'object') ? t.identity : null,
    draft: (t.draft && typeof t.draft === 'object') ? t.draft : { email: '', role: '' },
    busy: t.busy === true,
    notice: (t.notice && typeof t.notice === 'object') ? t.notice : null,
    issued: (t.issued && typeof t.issued === 'object') ? t.issued : null,
    error: (t.error && typeof t.error === 'object') ? t.error : null,
    capture: (t.capture && typeof t.capture === 'object') ? t.capture : null,
  };
}

// 1.6 (2026-09-25 optimize-16 w1a): the "Team & devices" head is gone — this
// file's panels sit on the Team page under its own head.
function heading() {
  return '';
}

// ── PANEL · the standing limits, and only the ones that are still true ──────
//
// The retired card's honesty was its one virtue, so the facts that survived
// the coworker alpha survive here. They are limits of THIS build, stated
// without a number this screen cannot read: the seat and device ceilings are
// the organization's, enforced by the cloud, and inventing a figure for them
// would be exactly the class of claim this file exists to stop making.

function limitsPanel() {
  return panel({
    id: 'tm-limits',
    title: 'What an invitation does and does not do',
    body: row({
      id: 'tm-limit-email',
      state: 'na',
      label: 'No invitation email is sent',
      val: 'by design',
      dim: true,
      help: 'Nothing is emailed to your teammate. You hand them the token yourself — in a '
        + 'message, on a call, in person. This build does not deliver invitations by mail, and '
        + 'a screen that implied it did would leave people waiting for something that is never '
        + 'coming.',
    })
      + row({
        id: 'tm-limit-seats',
        state: 'na',
        label: 'Seats and device slots are capped',
        val: 'set on the organization',
        dim: true,
        help: 'An organization holds a fixed number of member seats and device slots. When there '
          + 'is no free one the cloud refuses the admission or the enrolment, and it refuses it '
          + 'at redemption time rather than here. This screen cannot read the ceiling and cannot '
          + 'raise it.',
      })
      + row({
        id: 'tm-limit-enrol',
        state: 'na',
        label: 'Each person enrols their own Mac',
        val: 'never on their behalf',
        dim: true,
        help: 'Redeeming the token joins the person to the organization. Their Mac is enrolled '
          + 'from their own copy of the app, by them — no device is ever enrolled for someone '
          + 'else.',
      })
      + row({
        id: 'tm-limit-pull',
        state: 'na',
        label: 'One Mac publishes; the rest receive',
        val: 'pull-only',
        dim: true,
        help: 'Only the Mac holding the evidence-writer designation publishes what it collects. '
          + 'Every other enrolled Mac in the organization receives and publishes nothing, which '
          + 'is the normal, correct state for a teammate’s machine.',
      }),
    src: 'These are limits of this build and of the organization’s own settings, not of this screen.',
  });
}

// ── PANEL · the form ───────────────────────────────────────────────────────

function invitePanel(t) {
  const draft = t.draft;
  const busy = t.busy;
  const email = typeof draft.email === 'string' ? draft.email : '';
  const role = typeof draft.role === 'string' ? draft.role : '';

  const emailRow = row({
    id: 'tm-invite-email',
    state: email ? 'on' : 'unset',
    label: 'Teammate email',
    ctl: txtf({
      action: 'sn-team-invite-email',
      value: email,
      placeholder: 'name@example.com',
      ariaLabel: 'Teammate email',
      disabled: busy,
    }),
    help: 'Spelled exactly as their own cloud account spells it. Redemption is bound to that '
      + 'address by the cloud, so a token issued to the wrong spelling cannot be used by anyone.',
  });

  const roleRow = row({
    id: 'tm-invite-role',
    state: role ? 'on' : 'unset',
    label: 'Role',
    ctl: sel({
      action: 'sn-team-invite-role',
      options: ROLE_OPTIONS,
      current: role,
      ariaLabel: 'Role for this teammate',
      disabled: busy,
    }),
    help: 'There is no default. The organization’s owner is created with the organization and is '
      + 'never invited, so ownership is not offered here and the cloud would refuse it.',
  });

  const issueRow = row({
    id: 'tm-invite-issue',
    state: 'na',
    label: 'Issue the invitation',
    ctl: btn({
      action: 'sn-team-invite-issue',
      label: busy ? 'Issuing…' : 'Issue invitation',
      disabled: busy,
    }),
    help: 'The token appears once, on this screen, and expires 24 hours after it is issued. '
      + 'Whether this account may issue one is the organization’s decision — if it refuses, the '
      + 'refusal is printed here in full.',
  });

  const notice = (t.notice && typeof t.notice.text === 'string' && t.notice.text)
    ? t.notice.text
    : null;

  return panel({
    id: 'tm-invite',
    title: 'Invite a teammate', sub: 'Who else should see this workspace?', scope: SCOPE_TEAM,
    body: emailRow + roleRow + issueRow,
    foot: notice,
    src: 'Recorded on the organization’s invitation list. Nothing about this Mac changes.',
  });
}

// ── PANEL · the ceremony ───────────────────────────────────────────────────
//
// `token` is the cell's contents, already taken. On the render that has it,
// this panel is the one place in the app where the secret is visible; on every
// later render it is the place that says so.

function ceremonyPanel(issued, token) {
  const email = typeof issued.email === 'string' ? issued.email : '';
  const shownRole = roleLabel(issued.role);
  const expires = expiryText(issued.expiresAt);

  let body = '';

  if (token) {
    // TEXT, not an attribute. Nothing else on this page carries the value, and
    // the copy control reads it back from this element.
    body += '<div class="sn-help" style="max-width:none">'
      + `<code id="${TOKEN_TEXT_ID}" class="mono" style="overflow-wrap:anywhere">`
      + escapeHtml(token)
      + '</code></div>';
    body += row({
      id: 'tm-token',
      state: 'pend',
      label: 'Copy this token now',
      ctl: btn({ action: 'sn-team-invite-copy', label: 'Copy token' }),
      help: 'This is the only time it will be shown. Nothing on this Mac keeps a copy, and the '
        + 'cloud stores only a fingerprint of it — it cannot be shown again, by this screen or '
        + 'by anyone. Send it to your teammate, then have them paste it into Settings › Team '
        + 'on their own Mac.',
    });
  } else {
    body += row({
      id: 'tm-token',
      state: 'na',
      label: 'Invitation token',
      val: 'shown once — not kept',
      dim: true,
      help: 'The token was displayed once and nothing kept a copy of it. If it was not copied, '
        + 'revoke this invitation and issue a new one; the address can hold only one live '
        + 'invitation at a time.',
    });
  }

  body += row({
    id: 'tm-issued-to',
    state: 'on',
    label: 'Issued to',
    valHtml: email ? nw(email) : null,
    val: email ? null : 'not reported',
    dim: !email,
  });

  body += row({
    id: 'tm-issued-role',
    state: shownRole ? 'on' : 'unset',
    label: 'Role on redemption',
    valHtml: shownRole ? nw(shownRole) : null,
    val: shownRole ? null : 'not reported',
    dim: !shownRole,
  });

  body += row({
    id: 'tm-issued-expires',
    state: expires ? 'on' : 'unset',
    label: 'Expires',
    valHtml: expires ? nw(expires) : null,
    val: expires ? null : 'not reported',
    dim: !expires,
    help: expires
      ? 'After this moment the token is refused and a new invitation has to be issued.'
      : 'The cloud did not report an expiry this build could read, so none is stated here.',
  });

  // D-o — THE ONE FACT THE OWNER CAN STILL ACT ON.
  //
  // `reinvite` means the address is ALREADY a member, and redeeming this token
  // REWRITES their role. The moment before the token is handed over is the last
  // moment anyone can decide not to, so it is stated here, at full strength,
  // beside the token itself.
  if (issued.reinvite === true) {
    const from = issued.existingRoleLabel || roleLabel(issued.existingRole);
    body += row({
      id: 'tm-issued-reinvite',
      state: 'bad',
      label: 'This changes an existing member',
      val: 'role change',
      help: (email ? `${email} is already a member of this organization` : 'That address already belongs to a member of this organization')
        + (from ? `, as ${from}.` : '.')
        + ' Redeeming this token does not add someone new — it CHANGES their role'
        + (shownRole ? ` to ${shownRole}.` : '.')
        + ' If that is not what you meant, revoke this invitation instead of handing it over.',
    });
  }

  const revokeRow = issued.invitationId
    ? row({
      id: 'tm-issued-revoke',
      state: 'na',
      label: 'Revoke this invitation',
      ctl: btn({
        action: 'sn-team-invite-revoke',
        key: issued.invitationId,
        label: 'Revoke',
        tone: 'ghost',
      }),
      help: 'Stops the token being redeemable. If the person has already joined, nothing is '
        + 'revoked and this says so rather than reporting a failure.',
    })
    : '';

  return panel({
    id: 'tm-issued',
    title: 'Invitation issued',
    kick: 'one-time token',
    body: body + revokeRow,
    src: 'Held in this screen for as long as you stay on it. The token itself is held nowhere.',
  });
}

// ── PANEL · the refusal ────────────────────────────────────────────────────

function refusalPanel(err) {
  const code = typeof err.code === 'string' ? err.code : null;
  const message = typeof err.message === 'string' && err.message
    ? err.message
    : 'The cloud refused this invitation.';
  const blocking = typeof err.blockingInvitationId === 'string' && err.blockingInvitationId
    ? err.blockingInvitationId
    : null;

  let body = row({
    id: 'tm-refusal',
    state: 'bad',
    label: 'The cloud refused this invitation',
    valHtml: code ? nw(code) : null,
    val: code ? null : 'no code reported',
    dim: !code,
    help: message,
  });

  if (code === 'E_INVITE_ACTIVE_EXISTS') {
    if (blocking) {
      body += row({
        id: 'tm-refusal-blocking',
        state: 'pend',
        label: 'The invitation already out there',
        ctl: btn({
          action: 'sn-team-invite-revoke',
          key: blocking,
          label: 'Revoke it',
          tone: 'ghost',
        }),
        help: `The organization is holding a live invitation for that address, recorded as `
          + `${blocking}. Revoke it and issue again, or let your teammate use the token they `
          + 'already have. The refusal names the invitation but not when it expires, so this '
          + 'screen does not state an expiry for it.',
      });
    } else {
      body += row({
        id: 'tm-refusal-blocking',
        state: 'pend',
        label: 'The invitation already out there',
        val: 'not named',
        dim: true,
        help: ACTIVE_EXISTS_NO_TARGET_COPY,
      });
    }
  }

  return panel({
    id: 'tm-refusal-panel',
    title: 'Refused',
    body,
    src: 'The organization decides who may invite whom; this is its answer, printed unchanged.',
  });
}

// ── PANEL · not reachable from here ────────────────────────────────────────
//
// Every branch below points at Settings › Account rather than drawing a form
// that could not succeed. A form whose submit is refused for a reason the form
// cannot show teaches the owner that the problem is what they typed.

function elsewherePanel(id, statement, explanation) {
  return panel({
    id,
    title: 'Invite a teammate', sub: 'Who else should see this workspace?', scope: SCOPE_TEAM,
    body: neverConfiguredState({
      statement,
      explanation,
      stampIso: null,
    }),
  });
}

// ── PANEL · streaming captures on this Mac (release 18) ────────────────────
//
// The per-install switch behind the team capture lock (settings.teamCapture,
// electron/v2/sync/team-flags.js). It may be turned ON on a Mac that is signed
// in, connected to an organization, has team sync on and an owner, admin or
// manager membership there. It is drawn ALWAYS while saved on or running, so
// it can be turned off after a sign-out, a demotion or with team sync off.
// After the team cutover (settings.teamStreamingCutoverAt, main-only) main
// keeps it on, so it reads on with no control. Main reads the setting once
// per launch, so a change says it applies after a restart.

function _captureRole(ctx, id) {
  return roleOnThisMac({
    memberships: ctx && Array.isArray(ctx.cloudMemberships) ? ctx.cloudMemberships : null,
    orgId: id && typeof id.orgId === 'string' ? id.orgId : null,
  });
}

function _captureFacts(vm, ctx, id) {
  const i = id || {};
  return {
    // Team sync switched off (identity.enabled false) or no cloud surface is
    // not in the team, whatever the stale identity fields say.
    signedIn: i.signedIn === true && i.enabled !== false && i.available !== false,
    established: i.established === true,
    editionSyncOn: !!(vm && vm.editionSyncEnabled === true),
    role: _captureRole(ctx, i),
  };
}

function _captureEligible(vm, ctx, id) {
  return teamCaptureEligible(_captureFacts(vm, ctx, id));
}

function teamCapturePanel(vm, ctx, t) {
  if (!t) return '';
  const id = (t.identity && typeof t.identity === 'object') ? t.identity : {};
  const facts = _captureFacts(vm, ctx, id);
  const role = facts.role;
  const eligible = teamCaptureEligible(facts);
  const cap = t.capture || {};
  const saved = cap.saved === undefined ? null : cap.saved;
  const effective = cap.effective === true;
  const cutover = cap.cutover === true;
  if (!teamCaptureSwitchVisible({ ...facts, saved, effective, cutover })) return '';
  // Main's rule: the switch counts only with sync between Macs on.
  const view = teamCaptureSwitchView({ saved, effective, role, editionSyncOn: facts.editionSyncOn, cutover });
  const copy = teamCaptureCopy(role);
  const busy = cap.busy === true;
  // `data-on` carries the value the click REQUESTS. Off and not eligible: no
  // control at all (only turning it off is offered outside the team).
  // After the cutover (view.locked) main keeps it on: no control either.
  const action = busy || view.locked || (!view.on && !eligible) ? '' : 'sn-team-capture-switch';
  const dataAttrs = { on: view.on ? 'false' : 'true' };
  // One literal name (pinned by tests/a11y-switch-name-and-scroll-regions).
  const ctl = toggle(view.on, { action, label: 'Streaming captures on this Mac', dataAttrs });
  let body = row({ id: 'tm-capture-switch', label: copy.label, ctl, help: copy.help });
  if (view.locked && !view.pending && !view.dormant) {
    body += row({ id: 'tm-capture-cutover', label: 'Kept on after publishing streaming history', ctl: '', help: view.note });
  }
  // Release 18 sync-wire: running, but main's gate holds every capture until
  // this Mac has seen the team switch to shared streaming history.
  const waitWords = effective && view.on && !view.dormant ? cutoverWaitWords(cap.waiting) : null;
  if (waitWords) body += row({ id: 'tm-capture-waiting', label: CUTOVER_WAIT_LABEL, ctl: '', help: waitWords });
  if (view.dormant) {
    // Saved on, sync off: main runs nothing team-wide, captures are not held,
    // and a restart changes nothing. No Restart button.
    body += row({ id: 'tm-capture-sync-off', label: SYNC_OFF_LABEL, ctl: '', help: view.note });
  } else if (view.on && !eligible && facts.editionSyncOn) {
    // Saved on with sync on, outside the team: main runs (or will run) the
    // capture lock, and no turn can be had.
    // A known role that may not capture says so; otherwise not connected.
    body += role && !canEnableStreamingCapture(role)
      ? row({ id: 'tm-capture-role', label: ROLE_NOT_ALLOWED_LABEL, ctl: '', help: ROLE_NOT_ALLOWED_WORDS })
      : row({ id: 'tm-capture-offline', label: 'Not connected to the team', ctl: '', help: NOT_CONNECTED_WORDS });
  }
  if (view.pending) {
    // Offer Restart only when it leads somewhere useful: turning the lock off,
    // or turning it on for a Mac that is in the team.
    const nextOn = view.on && facts.editionSyncOn;
    const relaunch = canRelaunch() && (!nextOn || eligible);
    body += row({
      id: 'tm-capture-restart',
      label: 'Waiting for a restart',
      ctl: relaunch ? btn({ action: 'sn-team-capture-restart', label: 'Restart', disabled: busy }) : '',
      help: relaunch || (nextOn && !eligible) ? view.note : `${view.note} ${QUIT_REOPEN_WORDS}`,
    });
  }
  return panel({
    id: 'tm-capture',
    title: 'Streaming captures',
    sub: 'Can this Mac capture streaming numbers for the team?',
    scope: SCOPE_MAC,
    body,
  });
}

// ── The section ────────────────────────────────────────────────────────────

export function renderTeamSection(vm, ctx) {
  const t = teamState(vm);

  if (!t) {
    return heading() + panel({
      id: 'tm-loading',
      title: 'Invite a teammate', sub: 'Who else should see this workspace?', scope: SCOPE_TEAM,
      body: loadingState({
        statement: 'Reading this Mac’s cloud identity…',
        skeletonRows: 2,
      }),
    });
  }

  const id = t.identity;
  // Drawn in every state below (release 18 fix 2): saved on, it must stay
  // reachable to turn off even when signed out or with team sync off.
  const top = heading() + teamCapturePanel(vm, ctx, t);

  if (!id) {
    return top + panel({
      id: 'tm-unread',
      title: 'Invite a teammate', sub: 'Who else should see this workspace?', scope: SCOPE_TEAM,
      body: sectionErrorState({
        statement: 'This Mac’s cloud identity could not be read.',
        explanation: 'Without it there is no way to tell which organization an invitation would '
          + 'belong to, so no form is shown. Open the section again to retry.',
      }),
    });
  }

  if (id.available === false) {
    return top + panel({
      id: 'tm-unavailable',
      title: 'Invite a teammate', sub: 'Who else should see this workspace?', scope: SCOPE_TEAM,
      body: neverConfiguredState({
        statement: 'This build has no cloud surface, so it cannot issue invitations.',
        explanation: 'Everything this Mac collects stays on this Mac. Nothing here is waiting on '
          + 'you.',
        stampIso: null,
      }),
    });
  }

  if (id.enabled === false) {
    return top + elsewherePanel(
      'tm-disabled',
      'Team sync is switched off on this Mac.',
      'Invitations are issued through the organization this Mac is signed in to, and while the '
      + 'switch is off it is signed in to nothing. The switch is under “This Mac’s account” above.',
    );
  }

  if (id.loadError) {
    const detail = (typeof id.loadError.message === 'string' && id.loadError.message)
      ? id.loadError.message
      : 'The cloud identity read did not come back.';
    return top + panel({
      id: 'tm-loaderror',
      title: 'Invite a teammate', sub: 'Who else should see this workspace?', scope: SCOPE_TEAM,
      body: sectionErrorState({
        statement: 'This Mac’s cloud identity could not be read.',
        explanation: `${detail} No form is shown, because this screen cannot yet tell which `
          + 'organization an invitation would belong to.',
      }),
    });
  }

  if (!id.signedIn) {
    return top + elsewherePanel(
      'tm-signedout',
      'This Mac is not signed in to a cloud account.',
      'An invitation belongs to an organization, and this Mac is not signed in to one yet. Sign '
      + 'in under “This Mac’s account” above and this form appears here.',
    );
  }

  if (!id.established) {
    return top + elsewherePanel(
      'tm-unestablished',
      'This Mac is signed in, but not connected to an organization.',
      'Invitations are issued by the organization, so this Mac has to be connected to one first. '
      + 'Choose or create the organization under “This Mac’s account” above.',
    );
  }

  // The token, read from the cell without consuming it, so a background
  // repaint cannot erase the only copy.
  const token = t.issued ? peekToken() : null;

  return top
    + invitePanel(t)
    + (t.error ? refusalPanel(t.error) : '')
    + (t.issued ? ceremonyPanel(t.issued, token) : '')
    + renderSeedPanel(vm)
    + limitsPanel();
}

// ═══════════════════════════════════════════════════════════════════════════
// Actions
// ═══════════════════════════════════════════════════════════════════════════
//
// The section's own state rides on the chassis view model
// (`state.settingsChassis.team`) — the object handed to `render()` as its first
// argument — so this unit needs no new top-level state key and no ctx-key
// declaration in a file it does not own. Same posture as the Sync and
// Workspace sections.
//
// Every name is prefixed `sn-team-` : `team-*` is already taken on this route
// by the legacy Data › Team handlers, and shadowing one of those would break
// it silently.

function patch(ctx, next) {
  const chassis = (ctx.settingsChassis && typeof ctx.settingsChassis === 'object')
    ? ctx.settingsChassis
    : {};
  const team = (chassis.team && typeof chassis.team === 'object') ? chassis.team : {};
  ctx.settingsChassis = { ...chassis, team: { ...team, ...next } };
  return ctx.settingsChassis.team;
}

function readTeam(ctx) {
  const chassis = (ctx.settingsChassis && typeof ctx.settingsChassis === 'object')
    ? ctx.settingsChassis
    : {};
  return (chassis.team && typeof chassis.team === 'object') ? chassis.team : {};
}

function repaint(ctx) {
  if (typeof ctx._render === 'function') ctx._render();
}

export const teamSectionActions = {
  // Uncontrolled caret: the draft is recorded WITHOUT a re-render, so typing
  // an address is not interrupted, and the recorded value re-seeds the field
  // on whatever later render a refusal or a success causes.
  'sn-team-invite-email': (target, ctx, eventType) => {
    if (eventType && eventType !== 'input') return;
    const value = (target && typeof target.value === 'string') ? target.value : '';
    const team = readTeam(ctx);
    patch(ctx, { draft: { ...(team.draft || {}), email: value } });
  },

  'sn-team-invite-role': (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const value = (target && typeof target.value === 'string') ? target.value : '';
    // The picker's list is also the guard's: a value that is not one of the
    // invitable roles — a crafted attribute, a role from a future build, and
    // `owner` above all — is refused here and never reaches the cloud.
    const role = INVITE_ROLES.includes(value) ? value : '';
    const team = readTeam(ctx);
    patch(ctx, { draft: { ...(team.draft || {}), role } });
    repaint(ctx);
  },

  /**
   * Issue the invitation.
   *
   * The refusal and the success are the SAME shape of outcome as far as this
   * handler is concerned: both replace the panel state wholesale, so a stale
   * refusal can never sit under a fresh token and a stale token can never sit
   * under a fresh refusal.
   */
  'sn-team-invite-issue': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const team = readTeam(ctx);
    if (team.busy) return;

    const draft = team.draft || {};
    const email = (typeof draft.email === 'string' ? draft.email : '').trim();
    const role = typeof draft.role === 'string' ? draft.role : '';

    if (!email) {
      patch(ctx, { notice: { kind: 'error', text: 'Enter your teammate’s email address.' } });
      repaint(ctx);
      return;
    }
    if (!INVITE_ROLES.includes(role)) {
      patch(ctx, { notice: { kind: 'error', text: 'Choose a role for this teammate.' } });
      repaint(ctx);
      return;
    }

    // A new issue supersedes whatever the last one produced — including a
    // token the owner may not have copied. Dropped here, before the call, so
    // there is never a window where two tokens are live in this process.
    clearIssuedToken();
    patch(ctx, {
      busy: true, notice: null, error: null, issued: null, draft: { email, role },
    });
    repaint(ctx);

    let res;
    try {
      res = await issueInvitation({ email, role });
    } catch (err) {
      res = { ok: false, code: null, message: (err && err.message) || 'The invitation failed.' };
    }

    if (!res.ok) {
      patch(ctx, {
        busy: false,
        issued: null,
        notice: null,
        error: {
          code: res.code || null,
          message: res.message || null,
          blockingInvitationId: res.blockingInvitationId || null,
        },
      });
      repaint(ctx);
      return;
    }

    const inv = res.invitation || {};
    // THE ONE PLACE THE SECRET LANDS. Everything else about the invitation is
    // recorded on the panel; the token goes to the cell and nowhere else.
    stashToken(inv.token);
    patch(ctx, {
      busy: false,
      error: null,
      notice: { kind: 'success', text: 'Invitation issued. The token is below, once.' },
      issued: {
        invitationId: inv.invitationId || null,
        email: inv.email || email,
        role: inv.role || role,
        expiresAt: inv.expiresAt || null,
        reinvite: inv.reinvite === true,
        existingRole: inv.existingRole || null,
        existingRoleLabel: inv.existingRoleLabel || null,
      },
    });
    repaint(ctx);
  },

  /**
   * THE ONLY EGRESS FOR THE TOKEN.
   *
   * It is read from the element that is showing it, falling back to the cell
   * (which a repaint does not empty). A successful copy empties the cell. No
   * re-render follows, so a copy that silently failed leaves the owner with
   * the token still on screen to fall back on.
   */
  'sn-team-invite-copy': async (_target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const doc = (typeof document !== 'undefined') ? document : null;
    const el = doc ? doc.getElementById(TOKEN_TEXT_ID) : null;
    const token = (el && typeof el.textContent === 'string' && el.textContent) ? el.textContent : (peekToken() || '');
    if (!token) {
      showToast('warn', 'The token is no longer on screen. Revoke this invitation and issue a new one.');
      return;
    }
    const nav = (typeof navigator !== 'undefined') ? navigator : null;
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        await nav.clipboard.writeText(token);
        // Copied: the ceremony is done. The cell empties here (the text on
        // screen stays until the next paint, which then says "shown once").
        clearIssuedToken();
        // The toast names the act, never the value.
        showToast('success', 'Invitation token copied');
        return;
      } catch (_) {
        showToast('warn', 'Copy failed — select the token and copy it manually');
        return;
      }
    }
    showToast('warn', 'Copy failed — select the token and copy it manually');
  },

  /**
   * Revoke — reachable from two places, with one meaning.
   *
   * From the ceremony panel it retires an invitation the owner decided not to
   * hand over (or could not copy); from the refusal panel it retires the live
   * invitation that blocked a re-issue. `revoked:false` with `wasAccepted:true`
   * is not a failure — it is "they already joined", and it is reported as that.
   */
  'sn-team-invite-revoke': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const invitationId = (target && target.dataset) ? target.dataset.key : '';
    if (!invitationId) return;
    const team = readTeam(ctx);
    if (team.busy) return;

    patch(ctx, { busy: true, notice: null });
    repaint(ctx);

    let res;
    try {
      res = await revokeInvitation({ invitationId });
    } catch (err) {
      res = { ok: false, code: null, message: (err && err.message) || 'The revoke failed.' };
    }

    if (!res.ok) {
      patch(ctx, {
        busy: false,
        notice: { kind: 'error', text: res.message || 'Could not revoke that invitation.' },
      });
      repaint(ctx);
      return;
    }

    clearIssuedToken();
    patch(ctx, {
      busy: false,
      issued: null,
      error: null,
      notice: {
        kind: 'success',
        text: (res.revoked === false && res.wasAccepted === true)
          ? 'That person has already joined, so there was nothing left to revoke.'
          : 'That invitation is revoked and can no longer be redeemed.',
      },
    });
    repaint(ctx);
  },
};

/**
 * "Streaming captures on this Mac" (release 18). `data-on` carries the value
 * the click REQUESTS. Turning it on needs this Mac to be in the team (signed
 * in, connected, team sync on, a membership row); turning it off always works.
 * The server stays the authority on who may capture.
 */
teamSectionActions['sn-team-capture-switch'] = async (target, ctx, eventType) => {
  if (eventType && eventType !== 'click') return;
  const team = readTeam(ctx);
  const cap = (team.capture && typeof team.capture === 'object') ? team.capture : {};
  if (cap.busy) return;
  const on = !!(target && target.dataset && target.dataset.on === 'true');
  const id = (team.identity && typeof team.identity === 'object') ? team.identity : {};
  const role = _captureRole(ctx, id);
  if (on && !_captureEligible(ctx.settingsChassis, ctx, id)) {
    showToast('error', 'Connect this Mac to the team, with sync between Macs on, first.');
    repaint(ctx);
    return;
  }
  patch(ctx, { capture: { ...cap, busy: true } });
  repaint(ctx);
  const r = await setTeamCaptureSetting(on, { role });
  const after = readTeam(ctx).capture || {};
  patch(ctx, { capture: { ...after, busy: false, ...(r.ok ? { saved: on } : {}) } });
  if (!r.ok) {
    showToast('error', r.code === 'E_TEAM_CAPTURE_ROLE'
      ? 'This Mac’s role in the organization couldn’t be read, so that setting wasn’t changed.'
      : 'Couldn’t change that setting.');
  }
  repaint(ctx);
};

// Restart runs the normal quit, which cancels anything running here (a sweep
// on the evidence writer, a capture), so it asks first (fix round 2).
teamSectionActions['sn-team-capture-restart'] = async (_target, _ctx, eventType) => {
  if (eventType && eventType !== 'click') return;
  const go = await confirmModal({ ...RESTART_CONFIRM, tone: 'danger' });
  if (!go) return;
  const r = await relaunchApp();
  if (!r.ok) showToast('warn', QUIT_REOPEN_WORDS);
};

registerRouteActions('settings', teamSectionActions);

/**
 * load(state) — the data door.
 *
 * TWO jobs, and the first is a security obligation rather than a fetch: every
 * entry to this section EMPTIES the one-time token cell, so a token shown on a
 * previous visit cannot reappear on this one.
 *
 * The identity read decides which of the section's states is honest. It is
 * re-read on every entry, never cached: a session can expire, an organization
 * can be left, and the master switch can be turned off from Settings ›
 * Account — a stale answer here would draw a form that cannot succeed.
 */
export async function loadTeamSection(state) {
  if (!state) return;
  clearIssuedToken();

  const [identity, capture] = await Promise.all([
    loadIdentityVM().catch(() => null),
    loadTeamCaptureSwitch().catch(() => ({ saved: null, effective: false, cutover: false })),
  ]);

  const chassis = (state.settingsChassis && typeof state.settingsChassis === 'object')
    ? state.settingsChassis
    : {};
  const prior = (chassis.team && typeof chassis.team === 'object') ? chassis.team : {};

  state.settingsChassis = {
    ...chassis,
    team: {
      identity,
      // The draft survives a reload of the section; the issued invitation and
      // the last refusal do not. Both describe a moment that has passed, and
      // the token that belonged to the first one is already gone.
      draft: (prior.draft && typeof prior.draft === 'object') ? prior.draft : { email: '', role: '' },
      busy: false,
      notice: null,
      issued: null,
      error: null,
      capture: { saved: capture.saved, effective: capture.effective === true, cutover: capture.cutover === true, waiting: capture.waiting || null, busy: false },
    },
  };
  // The writer Mac's history action (drawn only there); a local read, no network.
  await loadSeedSection(state).catch(() => {});
}

/**
 * Release 18 sync-wire fix round 1: re-read only the Streaming captures row
 * (switch, cutover, waiting) when main says the team capture state changed —
 * the capture gate opening on a format-2 base among them — so Settings › Team
 * drops "Waiting for the team’s streaming history" without a navigation.
 * Nothing else in the section is touched (the draft and the one-time token
 * cell stay as they are). → true when the row's answer changed. Never throws.
 */
export async function refreshTeamCaptureState(state, api) {
  const chassis = state && state.settingsChassis && typeof state.settingsChassis === 'object' ? state.settingsChassis : null;
  const team = chassis && chassis.team && typeof chassis.team === 'object' ? chassis.team : null;
  if (!team) return false;
  let capture;
  try { capture = await loadTeamCaptureSwitch(api); } catch (_) { return false; }
  const prior = team.capture && typeof team.capture === 'object' ? team.capture : {};
  const next = {
    ...prior,
    saved: capture.saved, effective: capture.effective === true, cutover: capture.cutover === true, waiting: capture.waiting || null,
  };
  const same = ['saved', 'effective', 'cutover'].every((k) => prior[k] === next[k])
    && JSON.stringify(prior.waiting || null) === JSON.stringify(next.waiting);
  const cur = state.settingsChassis && state.settingsChassis.team;
  if (same || !cur) return false;
  state.settingsChassis = { ...state.settingsChassis, team: { ...cur, capture: { ...next, busy: cur.capture && cur.capture.busy === true } } };
  return true;
}

/**
 * badge — none, deliberately. The rail badge vocabulary is a claim about state,
 * and "you have not invited anyone" is a legitimate configuration rather than a
 * fault. Same ruling the Account and Personas sections record.
 */
