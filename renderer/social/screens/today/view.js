// screens/today/view.js — the V5 Today surface: THE CUSTOMIZABLE WIDGET BOARD.
//
// U-90 (W4, U20-SWAP-RECIPE.md §5 — THE TODAY SWAP): `renderTodayView` and the
// whole briefing page frame it composed (todayLabel · todaySkeleton ·
// renderNoArtist · renderFatal · renderMasthead · renderCoverage ·
// renderFooter · renderSection) are DELETED, along with the three section
// bodies they rendered — `signals.js`, `briefing.js` and `goals.js`. The board
// page below is the whole Today surface now. Its own honest empty/absent states
// are stated where they occur (an artist-less workspace draws no grid; a widget
// with no template renders U-09's typed absence naming what is missing) rather
// than in a shared page frame, because the board has no page frame: the header
// is one row and the rail is outside the grid.
//
// PURE. Everything here renders from arguments and touches no DOM and no module
// state — the board runtime hands its own snapshot in (`boardSnapshot()`), so
// this file stays a string function like every other view in the tree.
import { escapeHtml } from '../../lib.js';
import { popPressAttrs } from '../../components/kit/source-card.js';
import { icon } from '../../icons.js';

// ═══════════════════════════════════════════════════════════════════════════
// U-20 · THE BOARD PAGE — the customizable Today surface
// ═══════════════════════════════════════════════════════════════════════════
//
// PORTED FROM TODAY-REFINED.html:1428-1487 (the page markup) and :6936-6961
// (`renderHead`).
//
// THE ENTIRE PAGE HEADER IS ONE ROW: kicker · status pills · Customize. No
// headline, no subline, no board-stats row. The artifact records where each of
// those went: the headline and subline were removed outright, and the
// board-stats line moved INTO the dock, because in view mode it told the owner
// nothing they were about to act on.
//
// The alarm rail sits ABOVE the grid and OUTSIDE it, and is `display:none` when
// empty. It is not part of the board, so no customization can remove it.
//
// PURE. This function renders from `(vm, ctx, board)` and touches no DOM and no
// module state — the board runtime hands its own snapshot in as an argument, so
// this file stays a string function like every other view in the tree.

import { renderBoardHTML, availabilityOf, deskEmptyHTML } from './board.js';
import { roleOf } from '../../state/collect-role.js';
import { renderDockHTML } from './dock.js';
import { integrityState } from './alarm-rail.js';
import { goalSheetHTML } from './goal-form.js';
import { todayHeadHTML, missingBlockHTML } from './brief-view.js';
import { initialRoomClass } from './room-view.js';
import { setDeskContext } from './desk-context.js';
import { banner } from '../../components/kit/banner.js';

/**
 * boardKickerText(vm) — "today · <dataset date> · <artist>".
 *
 * The kicker NAMES THE WORKSPACE. Where the dataset has no date at all the
 * kicker says so rather than substituting a wall clock — this screen never
 * reads one.
 *
 * ── BUILD-PROSE → STATUS PILL (owner design review, 2026-08-26) ────────────
 * This used to end with a fourth clause — "finding tiers are not graded in
 * this build" / "no findings pass in this dataset" / "findings pass" — folded
 * into the SAME run of kicker prose as the workspace name. That clause is a
 * different KIND of fact than the rest of the line: the workspace/date NAME
 * the page, and the grading clause is a STATUS, exactly the kind of fact the
 * two pills beside the kicker already carry. It is now its own pill —
 * `gradingPillHTML`, below — rendered in `#statuspills` alongside
 * `integrityPillHTML`/`advisoryPillHTML`, and the kicker states only what it
 * is actually about.
 *
 * ── COLD-USABILITY SEND-BACK ITEM 2 (owner audit, 2026-08-27) ──────────────
 * `when` is `vm.datasetDate` — the day the CAPTURE SET was generated for
 * (adapters/_shared/dataset-clock.js's `datasetDate()`, never a wall-clock
 * read; see that module's header). Printed as bare "today · 2026-08-26 utc",
 * the leading page name and the stale date read as one claim — "today IS
 * 2026-08-26" — on any day the wall clock has moved past it, which is every
 * day this build is not reloaded on the exact date of its own last capture.
 * The date clause now says what it actually is, "data through <date> utc",
 * so "today" stays the page's own name and the date stays a provenance fact
 * beside it rather than continuing the same sentence as a claim about now.
 */
export function boardKickerText(vm) {
  const parts = ['today'];
  const when = vm && vm.datasetDate;
  // optimize-16 (2026-09-24): "UTC" is an abbreviation and is written as one.
  parts.push(when ? 'data through ' + when + ' UTC' : 'no dataset date in this build');
  const who = vm && vm.workspaceName;
  if (who) parts.push(who);
  return parts.join(' · ');
}

/**
 * startHereStripHTML(items, board) — cold-usability send-back item 1 (owner
 * audit, 2026-08-27): a fresh/thin profile paints a board that is mostly
 * empty widgets (M-4/H-2 — 8 of 14 stock cards on the audit's own real-data
 * profile) with no on-board pointer to any of the three doors that would
 * actually fill it. This is NOT a wizard and NOT a second onboarding flow —
 * it is one compact line, named in reading order, that hides itself the
 * moment the board is honestly populated.
 *
 * "LIVE COUNT IS LOW" IS READ, NEVER RE-DERIVED. `availabilityOf` is board.js
 * §2c's own classifier — the SAME function `renderBoardHTML`'s view-mode
 * partition already calls per item to decide servable vs. parked. This
 * function consumes that classification; it does not reimplement it. The
 * threshold is a plain majority: the strip shows while FEWER than half of
 * the board's placed instances read `'live'` (drew real content), and hides
 * the instant half or more do — the same board, unedited, simply crosses
 * into "healthily populated" as captures land and re-renders.
 *
 * THREE DOORS, IN ORDER, EACH A REAL DESTINATION:
 *   Capture     the manual-scrape surface — a plain `data-route="connections"`
 *               (the same generic `route` action Today's own widgets use
 *               to reach other pages).
 *   Import CSV  the existing global `open-import` action (app.js), which
 *               opens the multi-file streaming-data modal in place.
 *   Report      the Report SEGMENT inside Explore, which has no route of its
 *               own — reached through the route-scoped `today-open-report`
 *               verb this unit adds (handlers.js), mirroring settings/
 *               sections/data.js's `sn-open-export` two-step door.
 *
 * Never rendered in edit mode: a board being arranged is not the moment to
 * suggest filling it with data, and `sourceOf`/`board-src`'s own view-mode
 * gate (board.js) already draws that same line for the same reason.
 *
 * ── THE STRIP JUDGES SETTLED CARDS ONLY (adversarial finding, 2026-08-31) ───
 *
 * The progressive-first-paint unit gave `availabilityOf` a fourth answer,
 * `'settling'` (board.js §2c): on the new first paint `beginWidgetData()` has
 * an open `loading` envelope for EVERY data-bearing placed card, so the route
 * paints before a single read has landed. Against the old denominator that
 * reads as `live === 0` out of N — a perfect cold-start score — and a
 * fully-populated board flashed the onboarding strip at the owner who has been
 * using it for months. Worse, settlement is a LEAF PATCH by design: it never
 * full-renders, so nothing on the settle path could take the strip back down
 * again and it survived until some unrelated app render.
 *
 * The counted population is therefore the SETTLED cards — `live` over
 * `placed - settling` — and, because a partially-settled board would otherwise
 * decide the question on whichever one card happened to land first, the strip
 * is suppressed outright while ANY read is still in flight. "I do not know yet"
 * is not "you have no data": a board mid-settlement makes no claim at all, and
 * the honest render of an unanswered question is nothing. A read that never
 * resolves therefore holds the strip down forever, which is the correct
 * posture — the board has not told us it is cold, so we do not say so.
 *
 * Because the answer CAN change at final-settle (a genuinely cold profile whose
 * last read lands `empty`), `handlers.js`'s `flushSettled()` repaints this
 * strip's own slot node (`#sa-start-here`, see `startHereSlotHTML`) — a
 * bounded, strip-only patch in the same leaf-patch doctrine as the card patch
 * beside it, never a route render.
 */
export function startHereStripHTML(items, board, editing) {
  if (editing) return '';
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return '';
  let live = 0;
  let settling = 0;
  for (let i = 0; i < list.length; i += 1) {
    const avail = availabilityOf(list[i], { data: board && board.data });
    if (avail === 'live') live += 1;
    else if (avail === 'settling') settling += 1;
  }
  // Mid-settlement: the board has not finished answering, so it says nothing.
  if (settling) return '';
  const settled = list.length - settling;
  if (!settled) return '';
  if (live * 2 >= settled) return '';
  return '<div class="start-here" role="note" aria-label="Start here — three doors to real data">'
    + '<span class="sh-label">Start here</span>'
    + '<button type="button" class="sh-step" data-action="route" data-route="connections">'
      + '<span class="sh-n">1</span>Capture<span class="sh-sub">streaming portals</span></button>'
    + '<span class="sh-sep" aria-hidden="true">→</span>'
    + '<button type="button" class="sh-step" data-action="open-import">'
      + '<span class="sh-n">2</span>Import CSV<span class="sh-sub">streaming data</span></button>'
    + '<span class="sh-sep" aria-hidden="true">→</span>'
    + '<button type="button" class="sh-step" data-action="today-open-report">'
      + '<span class="sh-n">3</span>Report<span class="sh-sub">once data exists</span></button>'
    + '</div>';
}

/**
 * startHereSlotHTML(items, board, editing) — the strip's addressable home.
 *
 * The strip's verdict flips at final-settle, and settlement is a leaf patch
 * that never full-renders. A patch needs a node that EXISTS in both states, and
 * the strip's own element does not (its "off" state is the empty string), so
 * the page renders a permanent slot around it and the settle path rewrites the
 * slot's contents. The slot is `display: contents` (20-today.css), so it adds
 * no box and `.start-here`'s own margins keep composing against `.board-page`'s
 * column exactly as they did when the strip was an immediate child.
 *
 * Kept as its own tiny function rather than inlined so `handlers.js` patches
 * the slot with the SAME string the full render would have produced — the same
 * "one renderer, two call sites" discipline `patchWidgetCard` keeps with
 * `widgetHTML`.
 */
export const START_HERE_SLOT_ID = 'sa-start-here';

export function startHereSlotHTML(items, board, editing) {
  return '<div id="' + START_HERE_SLOT_ID + '">'
    + startHereStripHTML(items, board, editing) + '</div>';
}

/**
 * gradingPillHTML(vm) — the findings-tier grading state, as its own pill.
 *
 * The exact three answers `boardKickerText` used to fold into prose (see its
 * own note above), stated as one compact typed status rather than a clause
 * inside a longer sentence — the same demotion this row's other two pills
 * already model.
 *
 * ── 053 · THE FOURTH ANSWER, AND WHY IT HAD TO EXIST ───────────────────────
 * This pill and the Digest widget contradicted each other over the same
 * account, in the same paint. The pill's `else` branch read "no findings pass
 * has run over this dataset yet" while digest.js's note read "the detector pass
 * … ran and published no finding". Neither was lying: `passRan` was derived
 * from `generation !== null`, and an EMPTY publication inserted no finding row,
 * so it reported the same generation:null an account nobody had evaluated does.
 *
 * Migration 053 records the publication itself, so the two states are now
 * distinct on the wire and this pill states BOTH rather than folding one into
 * the other:
 *   passRan:true,  passFoundNothing:false  → "findings pass"
 *   passRan:true,  passFoundNothing:true   → "findings pass · none found"
 *   passRan:false                          → "no findings pass"
 *   tierGraded:false / passRan:null        → "finding tiers not graded"
 * The third of those is the ONLY one that may say a pass has not run, and it
 * now says so on the strength of a stored fact rather than of an absence.
 */
export function gradingPillHTML(vm) {
  const pass = vm && vm.findings;
  const graded = pass && pass.tierGraded === true;
  let label;
  let cls;
  let glyph;
  let aria;
  if (!graded || pass.passRan === null) {
    label = 'finding tiers not graded';
    cls = 'spill';
    glyph = '◇';
    aria = 'Finding tiers are not graded in this build.';
  } else if (pass.passRan === true && pass.passFoundNothing === true) {
    // A pass that finds nothing is a RESULT, not a gap. The pill stays in its
    // neutral style — nothing is wrong — but it does not claim findings either.
    label = 'findings pass · none found';
    cls = 'spill ok';
    glyph = '●';
    aria = 'A findings pass has run over this dataset and published no finding.';
  } else if (pass.passRan === true) {
    label = 'findings pass';
    cls = 'spill ok';
    glyph = '●';
    aria = 'A findings pass has run over this dataset.';
  } else {
    label = 'no findings pass';
    cls = 'spill';
    glyph = '◇';
    aria = 'No findings pass has run over this dataset yet.';
  }
  return '<span class="' + cls + '" aria-label="' + escapeHtml(aria) + '">'
    + '<span class="gl">' + glyph + '</span>' + escapeHtml(label) + '</span>';
}

/**
 * advisoryPillHTML(vm) — the device-local capture advisory.
 *
 * W2: a TENANT FACT, not an artist fact. It describes THIS Mac and does not
 * change when the artist switcher moves. An unknown gap prints as unknown; it
 * is never rendered as `0d`, which would claim a session ran today.
 *
 * ── A105 · THE THREE ANSWERS, AND WHY THERE ARE THREE ──────────────────────
 * The function's own rule above was stated and not enforced: `days != null`
 * counted as "known", so a `days` of 0 reached the DOM as
 * "no capture on this Mac · 0d" — a sentence that contradicts itself and reads,
 * at a glance, as "captured today". There are three distinct facts here and the
 * pill now keeps them apart:
 *
 *   days > 0   the artifact's own gap claim, verbatim (TODAY-REFINED.html:6958)
 *   days === 0 the most recent local session is dated the SAME DAY as the
 *              dataset. There is no gap to advise about, so the pill does not
 *              claim one — and it does not claim ignorance either, because the
 *              gap is known and it is zero.
 *   null       unknown, which is a real answer and is rendered as one.
 *
 * RECORDED DEVIATION (L1) — D-A105-1: the artifact hardcodes
 * `daysSinceLocalSession: 4` and therefore draws no zero form at all. The
 * same-day wording below is NOT in the artifact and is carried to the owner as
 * a contract question; what is not negotiable is that `0d` may not print under
 * a "no capture" claim, which is this file's own stated rule.
 *
 * B114 (POLISH campaign, L14): the pill's CLASS wore `.spill.adv` — the warn
 * amber, hue 74 — for all three answers, including the `sameDay` one, which
 * is the GOOD reading (a session ran the same day the dataset is dated). The
 * mockup reserves that amber for an actual gap (`no capture … · 4d`); reusing
 * it for the zero-gap case is a status hue rendered as decoration
 * (DESIGN-STANDARD §5 — "status hues mean status, never decoration"), and its
 * border/glyph measured ≈2.6:1 against the card surface besides, below the
 * 3:1 non-text minimum. The pill now branches its CLASS on the same three
 * answers the label already branches on: `gap` keeps `.spill.adv` (real
 * advisory, amber, unchanged); `sameDay` moves to `.spill.ok` — the pill
 * family's own affirmative register (alarm-rail.js's `integrityPillHTML`
 * already uses it for "N of N devices agree"), with the ● glyph that pairs
 * with it there; `unknown` keeps the plain neutral `.spill` (no color claim,
 * which is the honest reading of "we don't know"). Independently, `.spill.adv`
 * itself is darkened in 20-today.css (border + glyph now route through
 * `--warn-ink` instead of raw `--warn`) so the real-gap case clears ≥3:1 in
 * both modes rather than reading close to invisible.
 */
export function advisoryPillHTML(vm) {
  const a = vm && vm.advisory;
  const days = a && a.days != null ? Number(a.days) : null;
  const gap = days != null && days > 0;
  const sameDay = days === 0;
  let label;
  let aria;
  let cls;
  let glyph;
  if (gap) {
    label = 'no capture on this Mac · ' + days + 'd';
    aria = 'Device-local advisory: no capture session on this Mac in ' + days + ' days. Show detail.';
    cls = 'spill adv';
    // A filled warning mark survives the tiny 10px status-pair geometry;
    // the old open-circle glyph rasterized to a single measurable pixel.
    glyph = '!';
  } else if (sameDay) {
    label = 'capture on this Mac · same day';
    aria = 'Device-local advisory: the most recent capture session on this Mac is dated the same '
      + 'day as the dataset. Show detail.';
    cls = 'spill ok';
    glyph = '●';
  } else {
    label = 'capture history on this Mac unknown';
    aria = 'Device-local advisory: capture-session history for this Mac is unavailable. Show detail.';
    cls = 'spill';
    // Preserve the neutral unknown meaning while using a dense mark that is
    // measurable at the compact status size.
    glyph = '?';
  }
  return '<button class="' + cls + '" type="button" data-action="pop"' + popPressAttrs({ pop: 'advisory' })
    + ' aria-label="' + escapeHtml(aria) + '">'
    + '<span class="gl">' + glyph + '</span>' + escapeHtml(label)
    + '<span class="i">ⓘ</span></button>';
}

/**
 * healthFacets(vm) → the three header status facts, each graded once.
 *
 * optimize-16 (2026-09-24). The header used to print three uppercase mono
 * pills side by side — "FINDINGS PASS · DEVICE INTEGRITY NOT REACHABLE ·
 * CAPTURE ON THIS MAC · SAME DAY" — which read as a wall of equal-weight
 * warnings when two of the three were fine and the third was an unpaired
 * workspace's normal state. They collapse into ONE health dot + a short label
 * (`healthPillHTML`), and the three facts move, whole, into its popover
 * (`health` in pop-keys.js). Each facet is graded with the SAME rule its old
 * pill used (`gradingPillHTML`, `integrityState`, `advisoryPillHTML`), so no
 * fact changes meaning on the way in:
 *   ok       an affirmative, measured good state
 *   warn     something the owner can act on (a capture gap; devices disagree)
 *   neutral  unknown / not measurable here — never folded into ok
 */
export function healthFacets(vm) {
  const pass = vm && vm.findings;
  let findings;
  if (!(pass && pass.tierGraded === true) || pass.passRan === null) {
    findings = { tone: 'neutral', label: 'finding tiers not graded' };
  } else if (pass.passRan === true) {
    findings = { tone: 'ok', label: pass.passFoundNothing === true ? 'findings pass · none found' : 'findings pass ran' };
  } else {
    findings = { tone: 'neutral', label: 'no findings pass yet' };
  }
  const S = integrityState(vm);
  let integrity;
  if (!S.available) integrity = { tone: 'neutral', label: 'device integrity not reachable' };
  else if (S.diverged) integrity = { tone: 'warn', label: 'devices disagree' };
  else if (S.awaiting) integrity = { tone: 'neutral', label: 'awaiting comparable evidence' };
  else integrity = { tone: 'ok', label: S.agreed.length + ' of ' + S.total + ' devices agree' };
  const a = vm && vm.advisory;
  const days = a && a.days != null ? Number(a.days) : null;
  let capture;
  if (days != null && days > 0) capture = { tone: 'warn', label: 'no capture on this Mac · ' + days + 'd' };
  else if (days === 0) capture = { tone: 'ok', label: 'captured on this Mac the same day' };
  else capture = { tone: 'neutral', label: 'capture history on this Mac unknown' };
  return { findings, integrity, capture };
}

/**
 * healthPillHTML(vm) — the one header status control. The dot is the WORST
 * facet (warn > neutral > ok); the label names the warning when there is one,
 * otherwise states how many of the three checks are measured-good. The detail
 * is one click away (`data-pop="health"`), never dropped.
 */
export function healthPillHTML(vm) {
  const f = healthFacets(vm);
  const list = [f.capture, f.integrity, f.findings];
  const warn = list.filter((x) => x.tone === 'warn');
  const ok = list.filter((x) => x.tone === 'ok').length;
  let tone;
  let label;
  if (warn.length) {
    tone = 'warn';
    label = warn[0].label.charAt(0).toUpperCase() + warn[0].label.slice(1);
  } else if (ok === list.length) {
    tone = 'ok';
    label = 'All checks OK';
  } else {
    tone = 'neutral';
    label = ok + ' of ' + list.length + ' checks OK';
  }
  const aria = 'Status: ' + label + '. ' + list.map((x) => x.label).join('; ') + '. Show detail.';
  return '<button class="hpill hpill--' + tone + '" type="button" data-action="pop"' + popPressAttrs({ pop: 'health' })
    + ' aria-label="' + escapeHtml(aria) + '">'
    + '<span class="hdot" aria-hidden="true"></span>' + escapeHtml(label) + '</button>';
}

/**
 * TEAMMATE_FIRSTRUN_COACH_ID — the persisted dismissal id for
 * `firstRunTeammateCardHTML` below. Threaded through the SAME session-once
 * coach-mark Set every other dismissible hint in the product already uses
 * (components/command-palette.js's `coachMarksSeen`/`loadSeenCoachMarks`/
 * `markCoachSeen`, spec §4.2) — not a bespoke localStorage key. The card's own
 * dismiss control fires the ALREADY-REGISTERED global `'coach-dismiss'` action
 * with this id in `data-coach-id`; nothing new is registered for it.
 */
export const TEAMMATE_FIRSTRUN_COACH_ID = 'teammate-firstrun';

/**
 * firstRunTeammateCardHTML(vm, ctx) — D4, the teammate first-run card.
 *
 * Shown ONLY when `vm.workspaceEmpty` (adapters/today-adapter.js — no
 * connected platform account on any artist AND no snapshot, captured or
 * imported, anywhere in the install) and not already dismissed this browser
 * profile. A card, not a wizard: one line of framing, four numbered doors,
 * each a real `data-action="route"` deep link into a section that already
 * renders and does real work — never a synthetic step this build cannot
 * finish. No step claims to be done; the card only ever names where to go.
 *
 * THE FOUR DOORS, straight from the coworker onboarding runbook's §4 sequence
 * (docs/alpha/COWORKER-ONBOARDING-RUNBOOK.md), retargeted at where each step
 * actually lives in THIS build today:
 *   1. Sign in              Settings › Account — the sign-in form
 *      (screens/settings/account.js `_signInForm`).
 *   2. Enter your invitation Settings › Account, same section — the runbook's
 *      "Data › Team → Enter an invitation" door no longer exists (that route
 *      is unregistered, U1.1; its cloud-view.js is KEEP-DORMANT). The redeem
 *      control that used to live only there now renders on THIS section
 *      instead (`_inviteSection`, screens/settings/account.js) — same page,
 *      not a second one, wired for D4 by reusing the already-live
 *      `team:cloud:invite:accept` channel through
 *      `screens/data/team/cloud-adapter.js`'s existing `acceptInvitation`.
 *   3. Use this organization Settings › Account, same section again — the
 *      membership-row "Use this organization" button (`_chooserSection`),
 *      which appears automatically once step 2 has added a membership.
 *   4. Import the workspace snapshot Settings › Workspace — the "Import
 *      workspace…" door landed in `transferPanel()`
 *      (screens/settings/sections/workspace.js, the D3 high-defect fix).
 * Steps 1-3 sharing one destination is not a shortcut: that section is
 * state-driven and already shows exactly the right sub-form for wherever the
 * cloud identity actually is (sign-in form → invite/chooser → device roster),
 * so one door correctly carries three sequential moments on the same surface.
 */
export function firstRunTeammateCardHTML(vm, ctx, editing) {
  // Never in edit mode — same posture as startHereStripHTML just below, and
  // for the same reason (board.js's own view-mode gate on `board-src`): a
  // board being arranged is not the moment to suggest filling it with data.
  if (editing) return '';
  if (!vm || vm.workspaceEmpty !== true) return '';
  const seen = ctx && ctx.coachMarksSeen instanceof Set ? ctx.coachMarksSeen : null;
  if (seen && seen.has(TEAMMATE_FIRSTRUN_COACH_ID)) return '';
  const step = (n, title, body, action, section) => `<li class="tm-fr-step">`
    + `<span class="tm-fr-n">${n}</span>`
    + `<span class="tm-fr-body"><strong>${escapeHtml(title)}</strong><span class="tm-fr-step-sub">${escapeHtml(body)}</span></span>`
    + `<button type="button" class="btn sm" data-action="route" data-route="settings" data-section="${escapeHtml(section)}">${escapeHtml(action)}</button>`
    + `</li>`;
  return `<div class="tm-firstrun absence-plate" role="note" aria-label="Set this Mac up for your team">`
    + `<div class="tm-fr-head">`
      + `<span class="tm-fr-title">Joining a team that already uses Fanmetrics?</span>`
      + `<button type="button" class="tm-fr-dismiss" data-action="coach-dismiss" data-coach-id="${TEAMMATE_FIRSTRUN_COACH_ID}" aria-label="Dismiss">${icon('close', { size: 14 })}</button>`
    + `</div>`
    + `<p class="tm-fr-sub muted sm">This Mac has no accounts connected and nothing captured or imported yet. `
      + `If an owner already invited you, these four steps get it caught up — nothing here has been done for you yet.</p>`
    + `<ol class="tm-fr-steps">`
      + step(1, 'Sign in', 'connect this Mac to your Fanmetrics cloud account', 'Sign in', 'account')
      + step(2, 'Enter your invitation', 'redeem the token your organization owner gave you', 'Enter invitation', 'account')
      + step(3, 'Use this organization', 'bind this Mac to the organization you just joined', 'Choose organization', 'account')
      + step(4, 'Import the workspace snapshot', 'bring over the artist data already collected on other Macs', 'Import workspace', 'workspace')
    + `</ol>`
    + `</div>`;
}

// ── the board's notices (Today WB I-2) ─────────────────────────────────────
// The sentences that protect a stored board (an unreadable record kept as it
// is; the desk tiles put in front), each a kit banner with one OK, in the
// page's notice place: under What's missing, above the board. handlers.js
// decides which are still to be shown (memory only) and repaints this place
// when one is dismissed or the record is replaced.

export const BOARD_NOTICES_ID = 'sa-board-notices';

/** boardNoticeItemsHTML([{ key, text }]) -> the banners, or ''. */
export function boardNoticeItemsHTML(list) {
  return (Array.isArray(list) ? list : []).filter((n) => n && n.key && n.text)
    .map((n) => banner({ tone: 'info', text: n.text,
      action: { label: 'OK', action: 'board-notice-dismiss', dataAttrs: { notice: String(n.key) } } }))
    .join('');
}

/** boardNoticesHTML([{ key, text }]) -> the notice place, or '' when none. */
export function boardNoticesHTML(list) {
  const items = boardNoticeItemsHTML(list);
  return items ? '<div id="' + BOARD_NOTICES_ID + '" class="dk-notices">' + items + '</div>' : '';
}

/**
 * renderTodayBoardPage(vm, ctx, board) → the whole board surface.
 *
 * `board` is `handlers.js`'s `boardSnapshot()`. When it is not ready — no
 * artist in this workspace — the page renders the switcher's own honest empty
 * form and nothing else: a board with no artist to belong to is not an empty
 * board, and drawing an empty grid would say it was.
 */
export function renderTodayBoardPage(vm, ctx = {}, board = {}) {
  const items = Array.isArray(board.items) ? board.items : [];
  const editing = board.editing === true;

  // SD-U03-7 (U-90, W4) — THE BOARD'S OWN ARTIST SWITCHER IS RETIRED.
  // TODAY-REFINED.html drew an in-body switcher because a standalone mockup
  // has no application chrome. The island chrome now carries the real one —
  // the workspace capsule at the top-left of every screen (layout/shell.js's
  // `#wscap`/`#wsbtn`/`#wsmenu`) — so rendering this one too would put TWO
  // artist switchers on the page AND duplicate the ids `#wsbtn`/`#wsmenu`,
  // which is a defect in any document (a duplicate id makes
  // `getElementById` order-dependent). The control is not lost, it moved:
  // screens/today/workspace.js keeps `setWorkspaces()` — the board still
  // resolves WHICH workspace it belongs to through it — and only
  // `renderSwitcherHTML` stops being called.
  // 2026-09-27 optimize-16 today — THE KICKER PILLS ROW IS CUT (owner-
  // approved Today-brief mock, part A). `boardKickerText`/`healthPillHTML`
  // stay defined and exported (tests and the popover machinery still use
  // them) but this page no longer renders them as a header row: the week
  // window now IS the header (`todayHeadHTML`, brief-view.js).
  // 1.9 Plan D Task 4: a widget's render gets no ctx, so the desk tiles read
  // the shell's chosen artist, the role, the scope and the brief from here.
  setDeskContext({
    scope: ctx.scope || null,
    chartWindows: ctx.chartWindows || null,
    activeArtistId: ctx.activeArtistId == null ? null : ctx.activeArtistId,
    collectRole: ctx.collectRole,
    brief: vm && vm.brief !== undefined ? vm.brief : null,
  });
  const roomClass = initialRoomClass();
  const brief = vm && vm.brief ? vm.brief : null;
  // 1.9 Plan D Task 13: the brief band is gone. The page is the one head
  // (day, week, Edit widgets, Present), the What's missing lines (no tile
  // draws them; see brief-view.js) and the board with its desk tiles.
  // `.board-page` is the `today` size container 22-today-brief.css queries.
  // The day comes from the route's load (index.js, on the board snapshot);
  // ctx.today is only read when the snapshot has none (tests, kit page).
  const today = ('today' in board ? board.today : ctx.today) || null;
  const headHTML = (withEdit) => todayHeadHTML(brief, { today }, { editing, withEdit })
    + missingBlockHTML(brief)
    + boardNoticesHTML(board.notices);

  if (!board.ready || !items.length && !board.packed) {
    // PACKAGED-QA fix — a TRUE first launch (zero artists) hits this exact
    // branch: handlers.js's initBoard() sets BOARD.ready=true/items=[] and
    // returns early when no artist resolves at all, which is precisely the
    // `vm.workspaceEmpty` condition firstRunTeammateCardHTML exists for
    // (today-adapter.js's own comment names "no artist at all"). The card was
    // previously wired only into the populated-board return below, so it was
    // unreachable in the one state it was built to coach a teammate through.
    // One honest surface: the card (with its four real doors) renders first
    // when eligible, with the existing absence sentence kept beneath it as
    // context; a dismissed card falls back to that sentence alone, unchanged.
    return '<div id="sa-board-page" class="board-page' + roomClass + '">' + headHTML(false)
      + firstRunTeammateCardHTML(vm, ctx, false)
      // The kit's empty state: one line, one action. A reader gets the line
      // and no action (the control is removed, never disabled). The envelope
      // wears the shared plate (U6.4): the kit empty state has no surface of
      // its own, and the content plane is never the backdrop.
      + '<div class="board-empty absence-plate">' + (roleOf(ctx) === 'reader'
        ? deskEmptyHTML('There is no artist on this Mac yet.', null)
        : deskEmptyHTML('There is no artist workspace to draw a board for.',
          { label: 'Add an artist', action: 'route', dataAttrs: { route: 'settings' } })) + '</div>'
      + '<div id="sa-board-live" class="sr" aria-live="polite" role="status"></div>'
      + '</div>';
  }

  // THE BOARD IS AN ISLAND (core/islands.js). It carries no freshness hash on
  // purpose — "no hash" means "always fresh, never stale", so the fresh render
  // string always wins and the island exists ONLY for its `onAdopt` hook, which
  // is the one post-render seam a screen gets without editing app.js. It is
  // where the pointer gesture is re-bound to the new node and where the tray
  // previews are measured.
  return '<div id="sa-board-page" class="board-page' + (editing ? ' editing' : '') + roomClass + '">'
    + headHTML(true)
    + firstRunTeammateCardHTML(vm, ctx, editing)
    + startHereSlotHTML(items, board, editing)
    + '<div class="board-wrap">'
      + '<div id="sa-board" class="board" data-chrome="' + escapeHtml(board.chrome || 'hairline') + '" '
        + 'data-island="today-board" data-island-id="today-board" '
        + 'style="--cols:' + (Number(board.cols) || 4) + '">'
        // FR-7: `board.data` is the iid-keyed widget-data map from
        // `boardSnapshot()`. It is the SAME object `rerenderBoard()` reads, so
        // a full-page render and an in-place board mutation can never disagree
        // about what a card has read. Absent (a board rendered before its
        // loads, or a caller that does not thread it) ⇒ every template falls
        // back to its pre-seam two-argument call.
        + renderBoardHTML(items, board.packed || { placed: [], holes: [] }, {
          editing, cfgFor: board.cfgFor, data: board.data, cols: board.cols,
          // optimize-16 · U14: only this full render marks cards for entrance.
          enter: !editing,
        })
      + '</div>'
      + (editing ? renderDockHTML(board) : '')
    + '</div>'
    // The config sheet's node lives in the page but OUTSIDE the board, so a
    // board re-render cannot destroy the dialog the user is typing in. It is
    // `hidden` from birth and only ever filled by the runtime.
    + '<div id="cfg" hidden role="dialog" aria-modal="false" aria-label="Edit widget"></div>'
    // optimize-16 · item 12: the new-goal sheet. Rendered from ctx (the goal
    // write-flow's own state, handlers.js) and OUTSIDE the board, so a board
    // re-render can never destroy the form the owner is typing in.
    + goalSheetHTML(ctx)
    + '<div id="sa-board-live" class="sr" aria-live="polite" role="status"></div>'
    + '</div>';
}
