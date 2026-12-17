// screens/today/alarm-rail.js — the integrity floor (U-20, M17).
//
// PORTED FROM TODAY-REFINED.html:6875-6935 (`integrityState` / `renderRail`).
//
// THE INTEGRITY RULE, unchanged: an alarm renders OUTSIDE the grid and no
// customization can hide it. **Customization may remove detail; it may never
// remove an alarm.** The rail is dormant on a healthy board — it renders a
// full-width band ONLY for an actual incident or the unplaced-alarm guard —
// which is exactly why both paths must be live rather than decorative.
//
// ── D-01 IS CLOSED (U7, 2026-08-27) — AND THE RAIL NOW SAYS THREE THINGS ────
//
// The artifact's unplaced-alarm guard asks one question: "are there open
// ERROR-TIER findings, and is no widget on this board showing them?" That
// question used to be ungradeable outright: the port map's data-gap list
// (D-01, [verified]) recorded that the finding-TIER taxonomy it rests on had
// no read model at all. It does now — `electron/v2/read-models/
// findings-read-model.js`, migrations 045/046/051/053, the boot-time seater
// (`electron/v2/findings/boot-pass.js`) and `adapters/findings-adapter.js`
// ship in this build, and `adapters/today-adapter.js`'s `loadFindings` reads
// them into the `vm.findings` contract below.
//
// What remains ungradeable is narrower, and this module keeps the two apart:
//
//   `tierGraded !== true`   THIS BOARD could not read the roster right now —
//                           no active workspace, a rejected `v2:findings:load`,
//                           a store that did not answer. A technical failure,
//                           never "the model doesn't exist".
//   `tierGraded === true,
//    passRan === false`     the roster IS readable and says, as a DATA FACT,
//                           that no detector pass has ever published for this
//                           account. Not a read failure — a thing that has
//                           not happened yet, and the boot-time pass closes it
//                           automatically at the app's next launch.
//   `tierGraded === true,
//    passRan === true`      a pass HAS published. `F.error` is then a real,
//                           graded answer — `[]` is a measured all-clear, not
//                           an unmeasured one — so the guard is free to judge
//                           it on the merits (branch 3 below).
//
// The first two are both "cannot vouch for an all-clear yet", for different
// reasons, and BOTH say so rather than falling silent — silence on an alarm
// rail READS AS AN ALL-CLEAR, and neither a stalled read nor an unrun pass has
// earned one. Only the third state, with a genuinely graded `F.error`, may
// render nothing: a pass that ran and found zero error-tier findings is a
// finding this rail actually measured, and manufacturing a band over it would
// be the same dishonesty in the other direction. An honest absent state is a
// finished feature; a fake all-clear on an integrity floor is the worst
// defect this surface can ship — and so is a fake incident.
//
// ── D-10, the second gate ───────────────────────────────────────────────────
//
// The integrity-incident band compares findings hashes ACROSS DEVICES, and that
// data is reachable only through `team.*` when `coordinationOnline` is true
// (D-10). A solo workspace has no divergence to report — not "no divergence
// found", which is a different claim. When the lane is gated the rail names the
// gate; it never renders an empty roster and never renders a zero.
//
// No DOM, no `await`, no `window.api`, no wall clock. Pure strings.

import { escapeHtml } from '../../lib.js';
import { allWidgets, hasTpl } from './board.js';
import { popPressAttrs } from '../../components/kit/source-card.js';

// R68 (1.9 Plan D Task 3): Today's info chips open on a press, never on hover.
const INTEGRITY_POP = popPressAttrs({ pop: 'integrity' });

/** Templates that carry error-severity findings — declared, not guessed. */
export function alarmTemplates() {
  const W = allWidgets();
  return Object.keys(W).filter((id) => W[id].alarm === 'error');
}

/**
 * integrityState(vm) → the ONE decision both the page pill and the rail read.
 *
 * `diverged` is the only condition that earns a full-width band; everything
 * else is the quiet pill. A device that has not reported is a WAITING state,
 * not a mismatch, and is labelled as one rather than dressed up as either an
 * error or an all-clear — which is why the pill says "2 of 3 agree" and never
 * "all devices agree".
 *
 * `available:false` is a real answer, not a failure: it means the coordination
 * lane is not reachable, and the caller must say so instead of implying health.
 *
 * F-05: an 'up' device only enters the AGREEMENT count if it also carries a
 * hash — `state === 'up'` says the device is online, nothing about whether it
 * has computed a findings hash to compare. Counting an up-but-hashless device
 * toward "agree" claims evidence that was never measured. Affirmative
 * agreement (`agreed.length > 0`) requires at least TWO comparable (non-null,
 * mutually equal) hashes; one comparable device — or zero — has nothing to
 * agree WITH, and `awaiting` names that as its own neutral state rather than
 * folding it into either "agree" or "diverged".
 */
export function integrityState(vm) {
  const I = vm && vm.integrity;
  if (!I || !Array.isArray(I.devices)) {
    return {
      available: false,
      reason: I && I.gate ? I.gate : 'coordination',
      devices: [],
      agreed: [],
      offline: [],
      total: 0,
      diverged: false,
      awaiting: false,
      engine: null,
    };
  }
  const devices = I.devices;
  const offline = devices.filter((d) => d.state !== 'up');
  // Comparable evidence: online AND carrying a hash. An 'up' device with
  // chip:null has reported but computed nothing comparable.
  const comparable = devices.filter((d) => d.state === 'up' && d.chip);
  // D-04: uniqueness is folded — 'A1B2' and ' a1b2 ' are the SAME hash, and a
  // producer that differs only in case or surrounding whitespace must not be
  // rendered as an integrity INCIDENT (the loudest state on this screen). The
  // fold is comparison-only: `d.chip` is never rewritten, so every display
  // path (the pill, the incident band, the ⓘ roster) still prints the device's
  // own raw chip verbatim.
  const hashes = comparable
    .map((d) => String(d.chip).trim().toLowerCase())
    .filter((c, i, a) => a.indexOf(c) === i);
  const diverged = hashes.length > 1;
  const agreed = (!diverged && comparable.length >= 2 && hashes.length === 1) ? comparable : [];
  return {
    available: true,
    reason: null,
    devices,
    agreed,
    offline,
    total: devices.length,
    diverged,
    // Neither a mismatch nor two-or-more comparable devices agreeing — the
    // distinguishable "cannot tell" state F-05 requires instead of a
    // fabricated agreement.
    awaiting: !diverged && agreed.length === 0,
    engine: I.engine || null,
  };
}

function band(tone, tag, title, detail, action) {
  return '<div class="alarm ' + tone + '">'
    + '<span class="atag">' + escapeHtml(tag) + '</span>'
    + '<div class="acon"><div class="at">' + escapeHtml(title) + '</div>'
    + (detail ? '<div class="ad">' + escapeHtml(detail) + '</div>' : '')
    + '</div>'
    + (action || '')
    + '</div>';
}

const RESTORE_BTN = '<button class="btn danger aact" type="button" data-action="restore-alarm">'
  + 'Add the widget</button>';

/**
 * renderRailHTML(vm, items) → the rail's children, or `''` when there is
 * genuinely nothing to say.
 *
 * `vm.findings` is the finding source (`adapters/today-adapter.js`'s
 * `loadFindings`). Its shape:
 *   { tierGraded: boolean, passRan: boolean|null, passFoundNothing: boolean|null,
 *     error: [{ label, entity, gapDays }], connections: {...}|null }
 * Three states, three sentences — see the header block above for why each one
 * earns its own branch rather than collapsing into "graded" vs "not".
 */
export function renderRailHTML(vm, items) {
  const rail = [];
  const list = Array.isArray(items) ? items : [];
  const errWidgets = alarmTemplates();
  const errPlaced = errWidgets.filter((t) => hasTpl(list, t));
  const F = (vm && vm.findings) || null;
  const who = (vm && vm.workspaceName) || 'this workspace';

  // ── 1 · THE UNPLACED-ALARM GUARD ─────────────────────────────────────────
  // The board is the owner's. The floor is not.
  if (!F || F.tierGraded !== true) {
    // The roster could not be read on THIS board right now — no active
    // workspace, a rejected `v2:findings:load`, a store that did not answer.
    // This is a TECHNICAL failure, not "the read model does not exist": the
    // finding-tier read model ships in this build (see the header block).
    // Saying nothing here would still read as an all-clear on the one rail
    // that must never imply one, so the guard stays live for it.
    if (!errPlaced.length) {
      rail.push(band(
        'local',
        'roster unreadable',
        'This board could not read the finding roster, so it cannot check whether your board is '
          + 'showing error-tier findings.',
        'The read failed or no workspace is active — the finding-tier model itself exists, but this '
          + 'board could not reach it just now. No widget carrying error-tier findings is on this board; '
          + 'adding one is the only way to see them once the roster is readable again.',
        RESTORE_BTN,
      ));
    } else {
      rail.push(band(
        'local',
        'roster unreadable',
        'This board could not read the finding roster.',
        'The read failed or no workspace is active. A widget that carries error-tier findings is on '
          + 'this board, so nothing is being hidden by customization — but the rail cannot confirm an '
          + 'all-clear and does not claim one.',
        null,
      ));
    }
  } else if (F.passRan !== true) {
    // The roster IS readable, and it says plainly that no detector pass has
    // ever published for this account — a DATA FACT, not a read failure. This
    // is a different absence from "ran and found nothing" (branch 3, which is
    // silent because that is a real, measured all-clear): here nothing has
    // been measured at all, so silence would still read as a clean bill of
    // health it never earned.
    if (!errPlaced.length) {
      rail.push(band(
        'local',
        'no pass yet',
        'No detector pass is on record for ' + who + ' yet, so it cannot tell whether any error-tier '
          + 'finding is open.',
        'The boot-time pass evaluates every account automatically the next time the app launches. No '
          + 'widget carrying error-tier findings is on this board; adding one now means you will see '
          + 'them as soon as a pass runs.',
        RESTORE_BTN,
      ));
    } else {
      rail.push(band(
        'local',
        'no pass yet',
        'No detector pass is on record for ' + who + ' yet.',
        'The boot-time pass evaluates every account automatically the next time the app launches. A '
          + 'widget that carries error-tier findings is already on this board, so nothing is being '
          + 'hidden by customization — but the rail cannot confirm an all-clear until a pass has run.',
        null,
      ));
    }
  } else {
    // The findings are the ACTIVE WORKSPACE'S and a pass HAS published for
    // it, so `F.error` is a real, graded answer. A workspace with zero open
    // error-tier findings has no alarm to hide, so the guard stays silent
    // there rather than inventing one — the guard exists to stop
    // customization hiding a MEASURED alarm, not to manufacture the
    // appearance of one.
    const openErr = Array.isArray(F.error) ? F.error : [];
    if (openErr.length && !errPlaced.length) {
      // B3 · RAW PLATFORM KEYS NEVER STAND ALONE IN COPY. The finding carries
      // its own human LABEL — the persona that owns the account, not the parent
      // brand — and the store key never leaves the store.
      const detail = openErr
        .map((f) => (f.label || f.entity || 'an account')
          + (f.gapDays != null ? ', ' + f.gapDays + ' days' : ''))
        .join(' · ')
        + (F.connections
          ? ' · ' + F.connections.error + ' of ' + F.connections.total + ' connections are in error'
          : '');
      rail.push(band(
        'bad',
        'not on your board',
        openErr.length + ' collector error' + (openErr.length === 1 ? ' is' : 's are')
          + ' open for ' + who + ' and no widget on this board shows '
          + (openErr.length === 1 ? 'it' : 'them'),
        detail,
        RESTORE_BTN,
      ));
    }
  }

  // ── 2 · THE INTEGRITY INCIDENT BAND ──────────────────────────────────────
  // Renders only on an ACTUAL findings-hash divergence between two synced
  // devices — the one integrity condition that is an alarm rather than a status.
  const S = integrityState(vm);
  if (S.available && S.diverged) {
    rail.push(band(
      'bad',
      'integrity incident',
      'Synced devices do not agree on today’s findings hash',
      'engine ' + (S.engine || 'unknown') + ' · '
        + S.devices.map((d) => (d.name || 'device') + ' ' + (d.chip || '—')).join(' · '),
      null,
    ));
  }

  return rail.join('');
}

/**
 * integrityPillHTML(vm) → the quiet header pill, the healthy-state form of the
 * band above. Never rendered when the rail is showing a divergence, and never
 * rendered as an all-clear when the lane is gated (D-10) — a pill that cannot
 * count devices says so and opens its own ⓘ.
 */
export function integrityPillHTML(vm) {
  const S = integrityState(vm);
  if (!S.available) {
    return '<button class="spill" type="button" data-action="pop"' + INTEGRITY_POP
      + ' aria-label="Device integrity is not reachable on this workspace. Show detail.">'
      + '<span class="gl">◇</span>device integrity not reachable<span class="i">ⓘ</span></button>';
  }
  if (S.diverged) return '';
  // F-05: fewer than two comparable (non-null, equal) hashes exist. This is
  // NOT "0 of N agree" (that would still claim a measured comparison) and NOT
  // "N of N agree" (the bug) — it is a distinguishable neutral state naming
  // what has not been measured yet.
  if (S.awaiting) {
    return '<button class="spill" type="button" data-action="pop"' + INTEGRITY_POP
      + ' aria-label="Device integrity has not measured comparable evidence yet. '
      + 'Show detail.">'
      + '<span class="gl">◇</span>awaiting comparable evidence<span class="i">ⓘ</span></button>';
  }
  return '<button class="spill ok" type="button" data-action="pop"' + INTEGRITY_POP
    + ' aria-label="Integrity: ' + S.agreed.length + ' of ' + S.total
    + ' devices agree on today’s findings hash. Show detail.">'
    + '<span class="gl">●</span>' + S.agreed.length + ' of ' + S.total
    + ' devices agree<span class="i">ⓘ</span></button>';
}
