// screens/settings/sections/engine.js — U-73 · SETTINGS §8, ENGINE & INSIGHTS.
//
// CONTRACT (read-only, owner checkout):
//   /Users/jdoe/Desktop/Fanmetrics Alpha/SETTINGS-REFINED.html
//     DECISIONS   :889-910  — the owner decisions register, FIVE items
//     secEngine() :912-970  — THREE panels
//                             1 Notification budget   5 rows
//                             2 Muted findings        3 rows
//                             3 Owner decisions       5 `.dec` items
//     head(...)   :959-962  — verbatim head copy
//
// ── THE TWO CLAIMS THIS SECTION REFUSES TO MAKE ───────────────────────────
// 1. `3 of 3 used` (budget row 1) and `kick: 'last pass · 2026-08-13'`.
//    PORT-MAP §4 D-01: `briefing-read-model.js` and
//    `notifications-read-model.js` carry NO tier or severity field, so the
//    three-seat interrupt accounting has no read model at all. The CAP is a
//    documented engine decision and ports as one; the USED count is a
//    reading nothing in this build can take, so it renders absent rather than
//    as the artifact's mock `3 of 3`. D-U73-5.
// 2. `“Pantomime is running below baseline” · muted 2026-06-11 → re-shows
//    2026-12-11` (muted row 1). There is no suppressions read model; a named
//    finding with two dates on it would be a fabricated record about a real
//    artist. The row keeps its place and states what is missing. D-U73-6.
//
// ── AND THE FOUR IT DOES MAKE, BECAUSE THEY ARE RULINGS, NOT DATA ─────────
// The decisions register is a transcription of `CONVERGENCE-ARCHITECTURE.md`
// §11.1-§11.5 — five recorded owner decisions, one ruled and four open. That
// is a document, not a measurement, and it ports verbatim. O5 is explicit
// that the four open ones RENDER PENDING AND WIRE NOTHING: there is no
// control anywhere in this file's decisions panel, because a control would
// present a choice as already made.

import { escapeHtml } from '../../../lib.js';
import { SETTINGS_GAPS } from '../../../adapters/settings-adapter.js';
import { row, how } from '../row.js';

/**
 * D-01, in this section's own words. Named once so the two rows that hit it
 * cannot drift into two different sentences about the same missing model.
 */
const FINDING_TIER_GAP = Object.freeze({
  id: 'D-01',
  statement: 'Per-pass interrupt accounting is not on the record.',
  // F-14: was "No read model carries a finding tier or a per-pass seat count".
  // "Read model" is how WE talk about it; the owner needs to know what is and
  // is not counted, not which layer would have counted it.
  explanation: 'Nothing in this build counts what a pass interrupted you about, or how many of the '
    + 'three seats it used, so those numbers cannot be shown here. The cap below is a rule the '
    + 'engine follows; the usage against it is simply not recorded.',
});

const SUPPRESSIONS_GAP = Object.freeze({
  id: 'R-P2',
  statement: 'The suppressions ledger is not readable from this surface.',
  // F-14: was "recorded in the suppressions namespace … no read model exposes
  // that ledger" — a storage location and a layer name, neither of which the
  // owner can act on. The fact they need is that mutes are kept and cannot be
  // listed back.
  explanation: 'Mutes are kept, and they expire on dataset event-dates rather than on the clock — '
    + 'but nothing in this build can read the list back, so this panel cannot say which findings '
    + 'are muted or when they return. An empty list is not shown, because an empty list would '
    + 'claim nothing is muted.',
});

/**
 * THE OWNER DECISIONS REGISTER — SETTINGS-REFINED.html:889-910, transcribed.
 *
 * `ruled` is a stamp string when the decision has been ruled and `null` when
 * it has not. FOUR OF THE FIVE ARE NULL and that is the acceptance check: the
 * register is honest about how much of the engine's behaviour is still a
 * default running unconfirmed rather than a decision taken.
 *
 * `recd` marks the option the code does today. It is a MARKER, not a control:
 * nothing in this file emits a `data-action`.
 */
export const OWNER_DECISIONS = Object.freeze([
  Object.freeze({
    ref: '§11.1',
    title: 'Version-skew policy',
    ruled: 'RULED 2026-08-14',
    options: Object.freeze([
      Object.freeze({
        label: 'Pause the stale device until it updates',
        note: 'blocking dialog on open; declinable, analytics stay paused',
        recd: true,
      }),
      Object.freeze({
        // F-14: was 'Superseded R25 draft' — a decision code, rendered.
        label: 'Show a labelled preview and nudge the team to update',
        note: 'the stale device keeps reading, marked as behind — not the option that was chosen',
        recd: false,
      }),
      Object.freeze({
        label: 'Laggard veto',
        note: 'the slowest device freezes the surface',
        recd: false,
      }),
    ]),
    foot: 'Ruled 2026-08-14. “Analytics will be paused until the newest version is installed.” — a '
      + 'device behind the newest version blocks on open, may decline, and while stale evaluates '
      + 'nothing, publishes nothing and shows no findings surfaces. Updating reopens them. Per '
      + 'device: up-to-date teammates are unaffected. Sub-point still open — capture and sync '
      + 'during the pause; recommended allowed, since a capture row does not depend on the engine '
      + 'version.',
  }),
  Object.freeze({
    ref: '§11.2',
    title: 'Retention authority',
    ruled: null,
    options: Object.freeze([
      Object.freeze({
        label: 'Owner identity key',
        note: 'recoverable via the wordlist, snapshot-quorum regenesis',
        recd: true,
      }),
      Object.freeze({
        label: 'Per-device key',
        note: 'a lost machine takes the authority with it',
        recd: false,
      }),
    ]),
    foot: 'Confirm. Hanging authority off the person rather than the machine is what makes a stolen '
      + 'laptop a nuisance instead of a catastrophe.',
  }),
  Object.freeze({
    ref: '§11.3',
    title: 'Suppression scope',
    ruled: null,
    options: Object.freeze([
      Object.freeze({
        label: 'Team-wide, with per-user “show anyway”',
        note: 'a mute travels; anyone can still look',
        recd: true,
      }),
      Object.freeze({
        label: 'Per-user only',
        note: 'everyone re-mutes the same finding',
        recd: false,
      }),
    ]),
    foot: 'Confirm. Integrity incidents are exempt from suppression under either option.',
  }),
  Object.freeze({
    ref: '§11.4',
    title: 'Gossip transport',
    ruled: null,
    options: Object.freeze([
      Object.freeze({
        label: 'Reuse the sync relay',
        note: 'one transport, one set of failure modes',
        recd: true,
      }),
      Object.freeze({
        label: 'A second channel',
        note: 'more reach, twice the surface to keep honest',
        recd: false,
      }),
    ]),
    foot: 'Recommended: reuse the relay.',
  }),
  Object.freeze({
    ref: '§11.5',
    title: 'ACTIVE window constant',
    ruled: null,
    options: Object.freeze([
      Object.freeze({
        label: '14 dataset-days, boundary inclusive',
        note: '≤ 14d ACTIVE, > 14d inactive',
        recd: true,
      }),
      Object.freeze({
        label: 'A different constant',
        note: 'any value works; it has to be exact and shared',
        recd: false,
      }),
    ]),
    foot: 'Confirm. Measured in dataset time so two devices holding the same data always derive the '
      + 'same ACTIVE set.',
  }),
]);

/** How many of the five are still open. Derived, never typed. */
export function pendingDecisionCount() {
  return OWNER_DECISIONS.filter((d) => !d.ruled).length;
}

/* ── panel 1 · Notification budget ────────────────────────────────────────── */

function budgetRows() {
  return row({
    id: 'en-budget',
    state: 'on',
    label: 'Notification budget',
    val: '3 seats per pass',
    help: 'A hard cap of three interrupting findings per pass. Everything above the cap becomes a '
      + 'badge, not a notification — the cap is the reason the surface stays worth reading. '
      + `${FINDING_TIER_GAP.statement} ${FINDING_TIER_GAP.explanation}`,
    prov: 'The cap is a stated rule; how much of it a pass spends is not recorded',
  })
  + row({
    id: 'en-milestone-slot',
    state: 'on',
    label: 'Milestone slot',
    val: 'fixed · outside the cap',
    help: 'Milestones hold their own slot and never compete with the three seats above.',
  })
  + row({
    id: 'en-one-seat',
    state: 'on',
    label: 'One seat per release, per pass',
    val: 'in force',
    help: 'A second finding about the same release is grouped rather than promoted, so one loud '
      + 'release cannot spend the whole budget on itself.',
  })
  + row({
    id: 'en-digest',
    state: 'on',
    label: 'Digest',
    val: 'one line per family',
    help: 'The same pass collapses to one aggregate line per family. Same findings, same numbers, '
      + 'less shouting.',
  })
  + row({
    id: 'en-fatigue',
    state: 'on',
    label: 'Local fatigue timer',
    val: '30h · device-local',
    help: 'Timers and seen-state decorate notifications only. They never change what the shared '
      + 'roster says a finding is.',
    prov: 'An advisory kept on this Mac — not part of what the team agrees on',
  });
}

/* ── panel 2 · Muted findings ─────────────────────────────────────────────── */

function mutedRows() {
  return row({
    id: 'en-muted-list',
    state: 'unset',
    label: 'Muted findings',
    help: `${SUPPRESSIONS_GAP.statement} ${SUPPRESSIONS_GAP.explanation} Expiry is keyed to dataset `
      + 'event-dates, not to the wall clock — so a mute cannot quietly expire because a machine sat '
      + 'idle, and it expires on the same date on every device.',
    prov: 'Mutes are recorded, but nothing in this build can read the list back',
  })
  // O5 §11.3 — the scope of a mute is UNRULED, so whether a per-user escape
  // hatch exists at all is the open question. A switch here would answer it.
  + row({
    id: 'en-show-anyway',
    state: 'pend',
    label: 'Show muted findings anyway on this device',
    tag: 'not decided yet',
    // F-14: the two "§11.3" citations here and in the row below are gone. The
    // owner does not need the paragraph number to understand that the question
    // is open — they need to know WHICH question, and that is already said.
    help: 'A per-user escape hatch from a team-wide mute would change what you see and never what '
      + 'the team decided. Whether mutes travel across the team at all has not been decided yet. '
      + `${SETTINGS_GAPS.unruledDecision.explanation}`,
    prov: 'Waiting on a decision that has not been taken',
  })
  + row({
    id: 'en-integrity',
    state: 'na',
    label: 'Integrity incidents',
    val: 'never suppressible',
    help: 'Exempt by construction. There is no control here because there is no setting — and that '
      + 'stays true whichever way the question about muting scope is decided.',
  });
}

/* ── panel 3 · Owner decisions ────────────────────────────────────────────── */

/**
 * One decision card. Every interpolated value is escaped at the render site,
 * and the `title` carrying the argument paragraph is escaped as an attribute.
 *
 * There is deliberately no `data-action` anywhere in this markup: acceptance
 * (c) is "5 items, 4 pending, ZERO wired controls", and the way to guarantee
 * zero is to emit none.
 */
function decisionCard(d) {
  const ruled = !!d.ruled;
  const opts = d.options.map((o) => (
    `<div class="sn-dopt${o.recd ? ' sn-recd' : ''}">`
    + `<span class="sn-doptlabel">${escapeHtml(o.label)}`
    + (o.recd
      ? `<span class="sn-doptmark">${escapeHtml(ruled ? 'ruled' : 'recommended')}</span>`
      : '')
    + '</span>'
    + `<span class="sn-doptnote">${escapeHtml(o.note)}</span>`
    + '</div>'
  )).join('');

  return `<div class="sn-dec${ruled ? ' sn-decruled' : ''}" title="${escapeHtml(d.foot)}">`
    + '<div class="sn-dechead">'
    + `<span class="sn-dectitle">${escapeHtml(d.title)}</span>`
    /* F-14 · WHAT THE OWNER READS IS THE STATUS, NOT OUR FILING SYSTEM.
       This used to emit `d.ref` — the spec section number, "§11.1" — beside the
       literal string 'DECISION PENDING'. Both are internal vocabulary: a
       paragraph number in a document the owner has never seen, and a
       shouted status in a register's voice rather than the product's. The
       `ref` field STAYS on the record below, because that is a real
       cross-reference for whoever maintains this file; it simply is not
       rendered. What replaces it says the same thing in the reader's terms. */
    + `<span class="sn-decref">${escapeHtml(d.ruled || 'Not decided yet')}</span>`
    + '</div>'
    + `<div class="sn-dopts">${opts}</div>`
    + '</div>';
}

function decisionCards() {
  return OWNER_DECISIONS.map(decisionCard).join('');
}

/* ── THE PARTS ────────────────────────────────────────────────────────────
   1.6 SETTINGS IA (2026-09-25 optimize-16 w1a): "Engine & insights" (old id
   `engine`, an alias of `alerts` now) is retired as a page, and its permanent
   ◆4 badge with it — the four open decisions cannot be made in the app, and a
   Settings badge may only mark something fixable on its page.
     · Alerts & insights › "How alerts are chosen" — the notification floor.
     · Advanced › Engine decisions — the register, as reference text.        */

/** Alerts & insights: the one-line floor, with the rules behind a disclosure. */
export function alertsFloorHow(ctx) {
  const c = ctx || {};
  return how({
    id: 'en-how',
    label: 'How alerts are chosen',
    summary: 'At most three findings interrupt you per pass; the rest wait on Today as a badge.',
    body: budgetRows() + mutedRows(),
    open: !!(c.settingsDisc && c.settingsDisc['en-how']),
  });
}

/** Advanced: the engine decision register (reference, no controls). */
export function engineDecisionsBody() {
  const open = pendingDecisionCount();
  return row({
    id: 'en-sum-open',
    label: 'Engine decisions still open',
    val: `${open} of ${OWNER_DECISIONS.length}`,
    help: 'Each one already has a default running. Nothing is blocked, and none is set here.',
  }) + `<div class="sn-decs">${decisionCards()}</div>`;
}

/** The alerts floor under its historical name (kept for the engine suites). */
export function renderEngineSection(_vm, ctx) {
  return alertsFloorHow(ctx);
}
