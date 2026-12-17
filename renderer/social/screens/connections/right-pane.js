// screens/connections/right-pane.js — U-63 · THE CONNECTIONS RIGHT PANE.
//
// CONTRACT: CONNECTIONS-REFINED.html (run-start SHA, read-only in the owner's
// checkout). Anchors ported here: `INTEGRITY` :1450 · `renderRight()` :1458
// (the device rows, the `wins` capture-window bars, `drow()`, the discipline
// rows, the disposition register, the engine block, the "past N days · window
// unknown" list, the three-glyph legend, `paneft`).
//
// THE PART MISSING ENTIRELY FROM THE ELEVATED SKETCH. Six blocks — three
// expanded at rest, two collapsed behind disclosures carrying their headline
// fact on the summary row (B307), and one retired outright (B309):
//
//   1 Team · devices                     one row per paired device      OPEN
//   2 Dispositions · N at error          a COUNTED count per verb       OPEN
//   4 capture-or-lose window bars        one per connection with a stated window
//   5 Capture discipline                 3 authored rules + 2 counted rows OPEN
//   3 Engine · findings hash             fingerprint + the agreement row COLLAPSED
//   6 Past N days · window unknown       the connections nothing claims about COLLAPSED
//   7 Three states, three glyphs         RETIRED — the canvas `.legendnote`
//                                        already prints this legend (B309)
//
// ── L2 · THE THREE VALUES THE ARTIFACT INVENTS ──────────────────────────────
// The mockup's right pane is driven by a hand-written `INTEGRITY` literal: three
// named devices, a `role` per device, a `findings hash ✓ match` chip per device,
// an engine fingerprint `a3f21c`, and an agreement row reading `2 / 3 devices`.
// In this build:
//
//   • WHICH DEVICE HOLDS THE COLLECTOR ROLE is not on the record — RUL-10, and
//     `adapters/settings-device-adapter.js` · DEVICE_GAPS.collectorDesignation.
//   • FINDINGS-HASH AGREEMENT is not published per device — DEVICE_GAPS
//     .findingsHash. Nothing in the mesh says whether two devices re-derived the
//     same findings from the same admitted state.
//   • THE RULE-ENGINE FINGERPRINT has no channel at all: `team:diag:local`
//     returns `{ summaryText, logTail, generatedAt, peerId }` and carries no
//     engine hash (`electron/team/diag-bundle.js:224`).
//
// So each of those renders its TYPED ABSENT STATE and says which fact is
// missing. The agreement row is not deleted — it is answered with the agreement
// this build CAN observe (how many paired devices report the same app build),
// labelled as build identity and explicitly NOT as findings agreement. Recorded
// deviation (L1), driven by L2: a `✓ match` chip that nothing measured is the
// single worst outcome of a port.
//
// PURE STRING RENDERING for everything below `renderConnectionsRightPane`. The
// one async function in this file awaits EXISTING adapters only — it opens no
// channel, and `window.api` does not appear anywhere in this module.

import { escapeHtml, platformGlyph } from '../../lib.js';
import { finiteNum, NOT_CAPTURED_NOT_ZERO } from '../../lib/typed-null.js';
import { pr, nw } from '../../adapters/_shared/format.js';
import {
  CAPTURE_WINDOWS,
  CONNECTION_NAMES,
} from '../../adapters/connections-adapter.js';
import {
  DEVICE_GAPS,
  loadSettingsDevicesVM,
  loadSettingsSyncVM,
} from '../../adapters/settings-device-adapter.js';
import {
  DISPOSITION_VERBS,
  DISPOSITION_GLYPHS,
  dispositionCounts,
} from './dispositions.js';

/** The capture-or-lose window this pane measures against, named once. */
export const CAPTURE_WINDOW_DAYS = CAPTURE_WINDOWS.spotify.days;

/**
 * The verbatim line an UNUSED verb carries. Acceptance (b): a verb nobody
 * carries prints a COUNTED 0 with this sentence — never an omitted row and
 * never `◇`.
 */
export const COUNTED_ZERO_LINE =
  'No connection in this ledger carries it right now — that is a counted 0, not ◇ not-captured.';

/** The engine block's own gap, stated once. */
export const ENGINE_FINGERPRINT_GAP = Object.freeze({
  id: 'D-U63-1',
  statement: 'No rule-engine fingerprint is published to this device.',
  explanation: 'The local diagnostic bundle carries a summary, a log tail and this device’s own peer id. It '
    + 'carries no fingerprint of the rule engine that graded these connections, so no value is shown and no two '
    + 'devices are claimed to be running the same one.',
});

// ── THE INTEGRITY VM ────────────────────────────────────────────────────────

/**
 * buildConnectionsIntegrityVM(devicesVM, syncVM) — PURE. Shapes the two adapter
 * VMs this pane reads into the record both this pane and `node-panel.js` speak
 * from, so the two surfaces cannot disagree about the same machine.
 *
 * Every field is `null` where the payload did not carry it. There is no `|| 0`,
 * no `|| false` and no inferred collector anywhere below.
 */
export function buildConnectionsIntegrityVM(devicesVM, syncVM) {
  const d = (devicesVM && typeof devicesVM === 'object') ? devicesVM : null;
  const s = (syncVM && typeof syncVM === 'object') ? syncVM : null;

  const rows = (d && Array.isArray(d.devices)) ? d.devices : null;
  const devices = rows
    ? rows.map((r) => ({
      id: r.id || null,
      name: r.name || null,
      isSelf: r.isSelf === true,
      online: typeof r.online === 'boolean' ? r.online : null,
      revoked: typeof r.revoked === 'boolean' ? r.revoked : null,
      lastSeenIso: r.lastSeenIso || null,
      appVersion: r.appVersion || null,
      // RUL-10 / DEVICE_GAPS.collectorDesignation — never inferred.
      role: null,
      // DEVICE_GAPS.findingsHash — not published per device.
      findingsHash: null,
      meta: r.appVersion ? ('build ' + r.appVersion) : null,
    }))
    : null;

  // The agreement this build CAN observe: how many paired devices report the
  // same app build as the most common one. `null` when no device reports one —
  // it is never 0-of-N, because "nobody published a build" is not "nobody
  // agrees".
  let buildAgreement = null;
  if (devices && devices.length) {
    const tally = new Map();
    for (const dev of devices) {
      if (!dev.appVersion) continue;
      tally.set(dev.appVersion, (tally.get(dev.appVersion) || 0) + 1);
    }
    if (tally.size) {
      let top = null;
      let n = 0;
      for (const [k, v] of tally) if (v > n) { top = k; n = v; }
      buildAgreement = { build: top, agreeing: n, total: devices.length, reporting: [...tally.values()].reduce((a, b) => a + b, 0) };
    }
  }

  return {
    available: !!(d && d.available),
    read: !!(d && d.read),
    devices,
    deviceCount: devices ? devices.length : null,
    // RUL-10 — no channel records the assignment, so no device is the
    // collector as far as this build is concerned.
    collector: null,
    collectorGap: DEVICE_GAPS.collectorDesignation,
    findingsHashGap: DEVICE_GAPS.findingsHash,
    engine: {
      fingerprint: null,
      gap: ENGINE_FINGERPRINT_GAP,
      buildAgreement,
    },
    sync: s
      ? {
        lastSyncedIso: s.lastSyncedIso || null,
        relayOnline: (s.relay && typeof s.relay.online === 'boolean') ? s.relay.online : null,
        relayConfigured: (s.relay && typeof s.relay.configured === 'boolean') ? s.relay.configured : null,
        // B5 — THREE typed states, never collapsed into each other:
        //   'failed'  — the adapter placed the call and it threw (errors
        //               carries 'sync'). A FAILED read, not a recorded absence.
        //   'skipped' — the adapter never placed the call at all (no account
        //               to scope it to — `settings-device-adapter.js`'s own
        //               `attempted: false`). NOT attempted, not a failure.
        //   'ok'      — the call answered. `lastSyncedIso: null` here is a
        //               genuine "this account has never synced" reading.
        read: (Array.isArray(s.errors) && s.errors.includes('sync'))
          ? 'failed'
          : (s.attempted === false ? 'skipped' : 'ok'),
      }
      : null,
    errors: [
      ...((d && Array.isArray(d.errors)) ? d.errors : []),
      ...((s && Array.isArray(s.errors)) ? s.errors : []),
    ],
  };
}

/**
 * loadConnectionsIntegrity(accountId) → the integrity VM.
 *
 * The screen-level loader, in the same posture as `loadConnectionsBoard()` in
 * `handlers.js`: it awaits ADAPTERS and shapes nothing itself beyond the pure
 * builder above. It opens no IPC channel of its own — `window.api` is not
 * referenced in this module — and it never throws: a failed read narrows the
 * pane to its typed absent states rather than blanking the screen.
 *
 * B5 — `accountId` is the caller's active artist, THREADED THROUGH rather
 * than hardcoded, so the sync read is scoped to a real account whenever one
 * is selected. `loadSettingsSyncVM` never places its IPC call on a missing
 * account (see that function's own contract) — passing `null`/`undefined`
 * here when no artist is active is therefore a SKIPPED read, never the
 * deterministic main-process throw a hardcoded `null` used to cause on every
 * visit to this pane.
 */
export async function loadConnectionsIntegrity(accountId) {
  let devicesVM = null;
  let syncVM = null;
  try {
    devicesVM = await loadSettingsDevicesVM();
  } catch (_e) {
    devicesVM = null;
  }
  try {
    syncVM = await loadSettingsSyncVM(accountId || null);
  } catch (_e) {
    syncVM = null;
  }
  return buildConnectionsIntegrityVM(devicesVM, syncVM);
}

// ── small shared marks ──────────────────────────────────────────────────────

/**
 * A section heading, with the rule behind it on hover.
 *
 * B301 (POLISH iteration 1, second pass) — the optional `fact` argument exists
 * because a section kicker may not carry a NUMBER. R6 (`--fs-kicker`, mono 9.5)
 * is the one sanctioned sub-11 step on this surface and it is sanctioned only
 * for uppercase labels that carry no reading; B301's own acceptance sets an
 * 11px floor under any mono that carries a fact. `Dispositions · 0 at error`
 * put a count inside the kicker and so rendered a reading at 9.5px. The count
 * now rides an `.sfact` span at R5 — the SAME grammar `sectd()` already uses
 * for the headline fact on a collapsed section, so the open and the collapsed
 * section heading are one row idiom rather than two (§7, "rows share one
 * grammar per surface"). Callers with nothing to state pass no fact and the
 * span is not emitted at all.
 */
function sect(label, tip, fact) {
  return '<div class="sect' + (tip ? ' hz' : '') + '"'
    + (tip ? ' title="' + escapeHtml(tip) + '"' : '') + '>'
    + '<span class="sname">' + escapeHtml(label) + '</span>'
    + (fact ? '<span class="sfact">' + fact + '</span>' : '')
    + '</div>';
}

/**
 * B307 (POLISH iteration 1) — a COLLAPSED section, and the reason this file has
 * one at all.
 *
 * Measured before: the pane ran SIX flat sections and thirteen `.drow` rows to
 * ~1316px of content against a 900px viewport — 46% of the inspector below the
 * fold at first paint — with `disclosures: 0`: not one `details` element and
 * not one `aria-expanded` control anywhere in the rail. DESIGN-STANDARD §7
 * ("progressive disclosure over flat sprawl … long tails collapse behind
 * disclosures, at most three visual registers at rest per surface") makes a
 * flat six-section tail a defect rather than density.
 *
 * The rule applied here: a section stays EXPANDED when its rows are readings a
 * person acts on (which devices are paired, what needs a disposition, what the
 * capture discipline is). A section collapses when its whole content is one
 * standing fact — and then that fact rides the summary row itself, so nothing
 * is hidden and the tail simply stops competing for the eye. `<details>` is
 * used rather than a hand-rolled toggle: the UA gives it the keyboard
 * behaviour, the `aria-expanded` state and the reduced-motion posture for free.
 */
function sectd(label, headlineFact, tip, body) {
  return (
    '<details class="sectd">'
    + '<summary class="sect' + (tip ? ' hz' : '') + '"'
    + (tip ? ' title="' + escapeHtml(tip) + '"' : '') + '>'
    + '<span class="sname">' + escapeHtml(label) + '</span>'
    + '<span class="sfact">' + (headlineFact || '') + '</span>'
    + '</summary>'
    + '<div class="sbody">' + body + '</div>'
    + '</details>'
  );
}

/**
 * `drow()` :1517 — a short row, subject · value, with the rule it encodes in
 * the row's own popover. Never printed as prose.
 */
function drow(glyph, label, value, cls, tip) {
  return (
    '<div class="drow' + (tip ? ' hz' : '') + '"'
    + (tip ? ' title="' + escapeHtml(tip) + '"' : '') + '>'
    + '<span class="dg" aria-hidden="true">' + glyph + '</span>'
    + '<span>' + label + '</span>'
    + '<span class="dv ' + (cls || '') + '">' + value + '</span>'
    + '</div>'
  );
}

/** An absent value, in the pane's own voice. */
function absent(text, tip) {
  return '<span class="na' + (tip ? ' hz' : '') + '"'
    + (tip ? ' title="' + escapeHtml(tip) + '"' : '') + '>◇ ' + escapeHtml(text) + '</span>';
}

// ── BLOCK 1 · Team · devices ────────────────────────────────────────────────

export function renderDeviceRows(integrity) {
  const devices = (integrity && Array.isArray(integrity.devices)) ? integrity.devices : null;

  if (!devices) {
    return '<div class="paneabs">' + pr(
      integrity && integrity.available === false
        ? 'No device registry is reachable from this build, so no paired device is listed. That is ◇ not '
          + 'captured — it is not a count of zero devices.'
        : 'The device registry did not return a roster, so no paired device is listed. That is ◇ not captured — '
          + 'it is not a count of zero devices.') + '</div>';
  }
  if (!devices.length) {
    return '<div class="paneabs">' + pr(
      'The device registry returned no paired device. That is a counted 0: this workspace has nothing paired to '
      + 'it, and the roster is not missing.') + '</div>';
  }

  const roleTip = DEVICE_GAPS.collectorDesignation.statement + ' ' + DEVICE_GAPS.collectorDesignation.explanation;
  const hashTip = DEVICE_GAPS.findingsHash.statement + ' ' + DEVICE_GAPS.findingsHash.explanation;

  return devices.map((d) => {
    const pip = d.online === true ? 'up' : (d.online === false ? 'off' : 'unknown');
    const pipTip = d.online === true
      ? 'This device reported itself live at its last heartbeat.'
      : (d.online === false
        ? 'This device reported itself offline at its last heartbeat.'
        : 'This roster row carries no liveness reading at all — that is ◇ not captured, and it is not the same '
          + 'claim as offline.');

    // xss-b-r2-3: revoked is checked FIRST for this device too — a Mac whose
    // own roster row was revoked must not read as a plain "this device".
    const role = d.isSelf
      ? (d.revoked === true
        ? '<span class="drole revoked">this device \u00b7 revoked</span>'
        : '<span class="drole self">this device</span>')
      : (d.revoked === true
        ? '<span class="drole revoked">revoked</span>'
        : '<span class="drole na hz" title="' + escapeHtml(roleTip) + '">◇ role not recorded</span>');

    // A239 fix — this device's own heartbeat time and a CONNECTION's own
    // sync timestamp (the "synced <date>" chip every capture card prints,
    // card.js's renderConnectionChips) are two different measurements from
    // two different lanes (the device registry vs. the freshness ledger) and
    // can legitimately disagree by weeks without either being wrong. Printed
    // as a bare, unlabeled "last seen <date>" here, next to a bare "synced
    // <date>" on the cards below, they read as the SAME fact contradicting
    // itself. Naming the lane ("device heartbeat") and carrying the
    // distinction in the hover text keeps both readings honest.
    const lastSeenTip = 'This device\'s own last heartbeat to the device registry — a separate measurement from '
      + 'any single connection\'s own sync timestamp, printed on its capture card. A device can legitimately show '
      + 'an older heartbeat than a connection shows a sync date; neither corrects the other.';
    const lastSeen = d.lastSeenIso
      ? '<span class="hz" title="' + escapeHtml(lastSeenTip) + '">device heartbeat ' + nw(String(d.lastSeenIso)) + '</span>'
      : '';
    const meta = d.meta
      ? escapeHtml(String(d.meta)) + (lastSeen ? ' · ' + lastSeen : '')
      : (lastSeen || absent('no build and no heartbeat recorded'));

    return (
      '<div class="dev" data-conn-device="' + escapeHtml(String(d.id || '')) + '">'
      + '<span class="pipd ' + pip + ' hz" title="' + escapeHtml(pipTip) + '" aria-hidden="true"></span>'
      + '<span class="dname">'
      + (d.name ? escapeHtml(String(d.name)) : absent('unnamed device')) + '</span>'
      + role
      + '<span class="dmeta">' + meta + '</span>'
      + '<span class="hchip wait hz" title="' + escapeHtml(hashTip) + '">◇ agreement not published</span>'
      + '</div>'
    );
  }).join('');
}

// ── BLOCK 2 · the dispositions register ─────────────────────────────────────

/**
 * Acceptance (b). Every one of the four verbs is always a row. A verb nobody
 * carries prints `0 of N` — a COUNTED zero — and carries COUNTED_ZERO_LINE in
 * its own popover. It is never omitted and it is never rendered as `◇`.
 *
 * B308 (POLISH iteration 1) — WHEN EVERY VERB IS ZERO, the four rows collapse.
 * Measured before: '⚙ REPAIR 0 of 0', '⇄ REAUTHENTICATE 0 of 0', '↻ RECAPTURE
 * 0 of 0', '⊖ RETIRE 0 of 0' — four consecutive 32px rows (128px of a 900px
 * inspector) restating, four times over, exactly what the section header
 * 'DISPOSITIONS · 0 AT ERROR' one line above already stated, while the fifth
 * row ('◇ ungraded connections 4 of 16') carried the block's only non-zero
 * fact and sat LAST. §7's "one primary focus per state" and "empty states are
 * designed, honest, and compact" both fail on that geometry.
 *
 * Acceptance (b) is not weakened, it is relocated: every verb still renders a
 * COUNTED `0 of N` row carrying COUNTED_ZERO_LINE in its own title — inside a
 * disclosure, one click away, so the taxonomy stays discoverable and nothing
 * is claimed to be absent. The moment any verb is non-zero the rows come back
 * flat, because then they are readings rather than a restated header.
 */
export function renderDispositionRegister(connections, ctx) {
  const list = Array.isArray(connections) ? connections : [];
  const tally = dispositionCounts(list, ctx);
  const errs = list.filter((c) => c && c.health === 'error').length;

  // The verb list comes from the tally itself, so a fifth verb added to U-61's
  // vocabulary appears here as a counted row rather than being silently dropped.
  const rows = tally.verbs.map((k) => {
    const n = tally.counts[k];
    const verb = DISPOSITION_VERBS[k];
    const tip = verb.def + (n === 0 ? ' ' + COUNTED_ZERO_LINE : '');
    return drow(
      DISPOSITION_GLYPHS[k],
      '<span class="mono">' + escapeHtml(verb.key) + '</span>',
      nw(n + ' of ' + errs),
      n === 0 ? 'zero' : '',
      tip
    );
  }).join('');

  // What the tally is a tally OF. A board where rows could not be graded has
  // not been shown to be healthy, and the register says which is which. It is
  // PROMOTED above the verb register when the verbs are all zero, because it is
  // then the only fact in the block.
  const ungraded = tally.ungraded > 0
    ? drow('◇', 'ungraded connections', nw(tally.ungraded + ' of ' + tally.total), '',
      'These connections carry no health reading at all, so no disposition is computed for them. An ungraded '
      + 'connection is not evidence of an error and it is not evidence of health — it is ' + NOT_CAPTURED_NOT_ZERO + '.')
    : '';

  const allZero = tally.verbs.length > 0 && tally.verbs.every((k) => tally.counts[k] === 0);
  if (!allZero) return rows + ungraded;

  const verbList = tally.verbs.map((k) => DISPOSITION_VERBS[k].key).join(' · ');
  return (
    ungraded
    + '<div class="dzero hz" title="' + escapeHtml(
      'Every one of the ' + tally.verbs.length + ' disposition verbs (' + verbList + ') counts 0 of ' + errs
      + ' right now. ' + COUNTED_ZERO_LINE + ' Open the register below to read each verb and its own count.')
    + '">' + pr('Nothing needs a next step right now.') + '</div>'
    + '<details class="dverbs">'
    // B301 (second pass) — both numerals on this kicker row are wrapped by
    // `nw()`, so the 11px fact floor reaches them: R6 stays a numberless
    // uppercase label and every reading it carries steps to R5.
    + '<summary class="dvsum">the ' + nw(String(tally.verbs.length)) + ' kinds of next step · <b>' + nw('0 of ' + errs) + '</b> each</summary>'
    + '<div class="sbody">' + rows + '</div>'
    + '</details>'
  );
}

// ── BLOCK 3 · engine · findings hash ────────────────────────────────────────

export function renderEngineBlock(integrity) {
  const eng = (integrity && integrity.engine) || null;
  const gap = (eng && eng.gap) || ENGINE_FINGERPRINT_GAP;
  const gapTip = gap.statement + ' ' + gap.explanation;

  // A237 fix — this used to be a bare `<div class="fing">`/`.fing.na` block
  // with no label at all, sitting directly above three `.drow` rows that DO
  // carry a label column: next to them, a labelless line reads as a row with
  // an empty label cell, not as the deliberately unlabeled artifact value it
  // is. Routing it through `drow()` gives it the same glyph+label+value
  // anatomy as every other row in this pane — "every row has both halves" —
  // while the value itself keeps its own larger/mono `.fing` treatment.
  const fing = drow(
    '#',
    'fingerprint',
    eng && eng.fingerprint
      ? '<span class="fing">' + escapeHtml(String(eng.fingerprint)) + '</span>'
      : '<span class="fing na">◇ not published</span>',
    '',
    gapTip
  );

  const agree = eng && eng.buildAgreement;
  const agreeRow = agree
    ? drow('◈', 'same app build',
      nw(agree.agreeing + ' / ' + agree.total + ' devices'),
      agree.agreeing === agree.total ? 'ok' : 'warn',
      'Build identity, NOT findings agreement. ' + agree.agreeing + ' of ' + agree.total
      + ' paired devices report app build ' + agree.build
      + (agree.reporting < agree.total
        ? '; ' + (agree.total - agree.reporting) + ' report no build at all, which is ◇ not captured rather than disagreement.'
        : '.')
      + ' Whether two devices re-derived the same findings from the same admitted state is a different question, '
      + 'and this build does not publish it.')
    : drow('◈', 'same app build', absent('no device reports a build'), '',
      'No paired device carries an app build in the roster this pane read, so no agreement can be stated. That is '
      + '◇ not captured, not a disagreement.');

  // OSB-5 conform pass — the standalone `findings-hash agreement · ◇ not
  // published` row is GONE, folded, not dropped. The artifact's engine block is
  // the fingerprint plus exactly TWO rows (CONNECTIONS-REFINED.html:1566-1567);
  // this build had three, and the third restated — one section above, in the
  // same pane, in the same scroll — the `◇ agreement not published` chip that
  // `renderDeviceRows()` already prints on EVERY device row, carrying the very
  // same `DEVICE_GAPS.findingsHash` sentence in its own title. Per device is
  // the stronger placement of the two: it says which machines have not
  // published, not merely that nobody has. So the per-device chip is the one
  // that stays, and the pane stops saying it twice.

  // B5 — a FAILED read and a genuinely NEVER-SYNCED account used to render
  // identically (both landed on `sync.lastSyncedIso` falsy → `◇ never
  // recorded`), because the call that would have told them apart threw in the
  // main process and got swallowed into `errors: ['sync']` upstream. That
  // made a broken read indistinguishable from a measured absence — the exact
  // failure this pane's own vocabulary (`◇ role not recorded`, `◇ agreement
  // not published`) exists to never commit. `sync.read` now carries which of
  // the three this actually is, and each gets its own text: a failed read
  // says so, a skipped read says so, and only a call that ANSWERED and found
  // nothing renders `◇ never recorded`.
  const sync = integrity && integrity.sync;
  const syncValue = !sync
    ? ''
    : (sync.read === 'failed'
      ? absent('could not read')
      : (sync.read === 'skipped'
        ? absent('not attempted')
        : (sync.lastSyncedIso ? nw(String(sync.lastSyncedIso)) : absent('never recorded'))));
  const syncTip = !sync
    ? ''
    : (sync.read === 'failed'
      ? 'The replication read for this account did not answer, so this is a FAILED read — not a recorded '
        + 'absence. Whether this device has ever synced is not claimed either way; retry by reopening this pane.'
      : (sync.read === 'skipped'
        ? 'No artist is selected on this device right now, so no replication read was attempted for this pane. '
          + 'That is ◇ not attempted, not a recorded absence — selecting an artist lets this row read again.'
        : 'Connection health is derived on each device from its own copy of the capture ledger, so a device that '
          + 'has been offline can legitimately show an OLDER last-capture date than another. That is sync lag, '
          + 'not divergence.'));
  const syncRow = sync
    ? drow('◷', 'last sync', syncValue, sync.read !== 'ok' || !sync.lastSyncedIso ? 'warn' : '', syncTip)
    : '';

  return fing + agreeRow + syncRow;
}

// ── BLOCK 4 · the capture-or-lose window bars (`wins` :1470-1489) ───────────

export function renderWindowBars(connections) {
  const list = (Array.isArray(connections) ? connections : [])
    .filter((c) => c && c.meter && c.meter.state === 'window');

  if (!list.length) {
    return '<div class="paneabs">' + pr(
      'No connection in this ledger both states a retention window and has a measurable gap against the snapshot '
      + 'date, so no window bar is drawn. Nothing is claimed about what may have been lost.') + '</div>';
  }

  return list.map((c, i) => {
    const m = c.meter;
    const left = finiteNum(m.left);
    const frac = finiteNum(m.frac);
    const tone = left === null ? '' : (left <= 0 ? 'past' : (left <= 10 ? 'narrow' : ''));
    const who = c.username || c.personaName || c.accountName || null;
    const name = CONNECTION_NAMES[String(c.basePlatform || '')] || null;

    const tip = left !== null && left > 0
      ? left + ' days of headroom. The window closes ' + (m.closesOn || 'on a date this ledger cannot compute')
        + ' UTC, after which each further day of ' + (m.what || 'this platform’s audience data')
        + ' falls out of the artist dashboard permanently.'
      : (left !== null
        ? Math.abs(left) + ' days past the window — those days are not recoverable.'
        : 'This connection states a window but its distance to the snapshot date is not measurable, so no headroom '
          + 'is claimed.');

    return (
      '<div class="win hz" style="--i:' + i + '" title="' + escapeHtml(tip) + '">'
      + '<div class="wtop">'
      + '<span class="wname"><span class="plogo" aria-hidden="true">'
      + platformGlyph(String(c.basePlatform || ''), 16) + '</span>'
      + (who ? escapeHtml(String(who)) : (name ? escapeHtml(name) : absent('unnamed connection')))
      + '</span>'
      + '<span class="wnum">' + nw(m.elapsed + '/' + m.days + 'd') + '</span>'
      + '</div>'
      + '<div class="wtrk"><div class="wfill ' + tone + '" style="--w:'
      + (frac === null ? '0' : frac.toFixed(3)) + '"></div></div>'
      + '<div class="wcap">'
      + (c.lastCaptureDate ? nw(String(c.lastCaptureDate)) : absent('never captured'))
      + ' · '
      + (left === null
        ? absent('headroom not measurable')
        : (left > 0
          ? '<b>' + nw(left + 'd left') + '</b> → ' + (m.closesOn ? nw(String(m.closesOn)) : absent('close date not computable'))
          : '<b>' + nw(Math.abs(left) + 'd past') + '</b>'))
      + '</div></div>'
    );
  }).join('');
}

// ── BLOCK 5 · capture discipline ────────────────────────────────────────────

/**
 * Three AUTHORED rules and two COUNTED rows.
 *
 * The three rules are the same class of content as the Spotify procedure: they
 * are not measurements and they are not read from the ledger, so they are the
 * one place a fixed string is correct. The two counted rows below them are read
 * off the board's own hand-run set and are never defaulted.
 */
export function renderDiscipline(connections) {
  const hand = (Array.isArray(connections) ? connections : []).filter((c) => c && c.lane !== 'node');
  const noCadence = hand.filter((c) => finiteNum(c.cadenceDaysMedian) === null).length;
  const noFresh = hand.filter((c) => !c.freshness).length;

  const fallbackTip = hand.length
    ? noCadence + ' of the ' + hand.length + ' surfaces you capture here have no schedule of their own and are '
      + 'checked against their lane’s default; ' + noFresh + ' have never had a capture recorded.'
    : 'This board holds no hand-run connection at all, so neither count has anything to count.';

  const counted = hand.length
    ? drow('◇', 'On the default schedule', nw(noCadence + ' of ' + hand.length), '', fallbackTip)
      + drow('◇', 'Never recorded', nw(noFresh + ' of ' + hand.length), '', fallbackTip)
    : drow('◇', 'Hand-run surfaces', absent('none in this ledger'), '', fallbackTip);

  return (
    drow('◷', 'Schedule', 'weekly beats monthly', '',
      'Capture on a schedule you can keep. The data window keeps moving whether or not anyone opens the '
      + 'dashboard, so a steady weekly capture keeps more than an occasional big one.')
    + drow('▤', 'Loading panels', 'wait for them', '',
      'Let every audience panel finish loading before you capture. A panel that is still loading is saved as '
      + 'missing — never as zero.')
    + drow('⤢', 'Per-song locations', 'one song at a time', '',
      'The artist dashboard has no bulk export for per-song locations. A song you skip is saved as not captured '
      + 'for that day.')
    + counted
  );
}

// ── BLOCK 6 · past N days · window unknown ──────────────────────────────────

export function renderPastWindowUnknown(connections) {
  const list = (Array.isArray(connections) ? connections : [])
    .filter((c) => c && c.meter && c.meter.state === 'window-unknown')
    .filter((c) => {
      const g = finiteNum(c.gapDays);
      return g !== null && g > CAPTURE_WINDOW_DAYS;
    })
    .slice()
    .sort((a, b) => b.gapDays - a.gapDays);

  if (!list.length) {
    return '<div class="paneabs">' + pr(
      'No connection without a stated retention window is further behind than ' + CAPTURE_WINDOW_DAYS
      + ' days. That is a counted 0.') + '</div>';
  }

  return list.map((c) => {
    const name = CONNECTION_NAMES[String(c.basePlatform || '')] || null;
    const who = c.personaName || c.accountName || null;
    return (
      '<div class="lostrow">'
      + '<span class="plogo" aria-hidden="true">' + platformGlyph(String(c.basePlatform || ''), 16) + '</span>'
      + '<span>' + (name ? escapeHtml(name) : absent('unnamed platform'))
      + (who ? ' · ' + escapeHtml(String(who)) : '') + '</span>'
      + '<span class="lv">' + nw(c.gapDays + 'd') + '</span>'
      + '</div>'
    );
  }).join('');
}

// ── BLOCK 7 · three states, three glyphs — RETIRED FROM THIS PANE ───────────
//
// B309 (POLISH iteration 1). Acceptance (c)'s legend was printed TWICE in one
// document, at rest, with no interaction required to see both: the canvas's
// compact `.legendnote` one-liner at y=2478 ('0 captured zero · ◇ not captured
// · ⊘ filtered out — never rendered as each other ⓘ', view.js `_u60Canvas`)
// and, in this pane, a full 'THREE STATES, THREE GLYPHS' section at y=1160
// running a three-row `.glegend` plus a `.glegendnote` gloss — ~120px stating
// the same three facts in a second geometry. §7 ("progressive disclosure over
// flat sprawl") and §10's honesty-grammar CRAFT clause ("placement, register,
// consistency") both fail on a vocabulary printed twice: two renderings of one
// legend are two chances to drift.
//
// The canvas one-liner is the one that stays. It is the more compact register,
// it sits at the foot of the surface whose glyphs it explains, and its ⓘ
// already opens U-09's long explanation (`conn:coverage`) — the same shared
// verbatim string this block used, so nothing is lost, including
// NOT_CAPTURED_NOT_ZERO, which that popover carries. `renderGlyphLegend` and
// its `.glegend`/`.glegendnote` styling are deleted rather than left dormant:
// a dead second copy is how the two drift back apart.

// ── THE PANE ────────────────────────────────────────────────────────────────

/**
 * renderConnectionsRightPane(vm, ctx) → the whole right pane, as an `<aside>`.
 *
 * `vm` is `loadConnectionsBoardVM()`'s board (or its typed-absent form) and
 * `ctx.connIntegrity` is `loadConnectionsIntegrity()`'s record. Either may be
 * absent: every block below states which fact it does not have rather than
 * disappearing, because a missing block reads as "there is nothing to say".
 */
export function renderConnectionsRightPane(vm, ctx = {}) {
  const connections = (vm && Array.isArray(vm.connections)) ? vm.connections : [];
  const integrity = (ctx && ctx.connIntegrity) || null;
  const errs = connections.filter((c) => c && c.health === 'error').length;

  // B6 (live-QA send-back) — this headline fact used to print `errs + ' at
  // error'` unconditionally, so a workspace with (say) 1 genuine run failure
  // and 7 merely cadence-stale connections printed "8 at error" here while
  // the filter bar's own red pip did the identical fold and every one of
  // those 7 cards, immediately below, says "nothing is reported as broken; it
  // is stale". `dispFailed`/`dispStale` split the same `errs` set the exact
  // way `connections-adapter.js`'s `healthWord`/`hasRunFailure` already split
  // it for the per-card grade — never re-derived, same fields. The register
  // below (`renderDispositionRegister`) is UNCHANGED: its own `errs`-keyed "n
  // of {errs}" ratios still ask "of every connection that needs some
  // disposition, how many need this verb", which stays true regardless of
  // failed/stale — only this SUMMARY fact was folding the two together.
  const dispFailed = connections.filter(
    (c) => c && c.health === 'error' && ((c.healthWord || c.health) === 'error')
  ).length;
  const dispStale = errs - dispFailed;
  const dispFact = dispStale > 0
    ? nw(dispFailed + ' failing · ' + dispStale + ' overdue')
    : nw(errs + ' failing');

  // optimize-16 (item 57) — plain sentences; every fact kept.
  const teamTip =
    'Social platforms are swept on one machine (the owner’s Mac) and arrive on every other device by '
    + 'sync. For-Artists and Pitching captures are done by hand on whichever device you are using.';

  const regTip =
    'Each failing or overdue connection names its next step in its details: who does it, what to do, and one of '
    + 'four kinds — repair, sign in again, capture again, or retire. None of them is a button here.';

  const engTip =
    'Each device grades connections from its own copy of the capture log. This build does not publish which '
    + 'version of the rules it used, so no version is shown.';

  const winTip =
    'Spotify for Artists keeps audience data for a rolling ' + CAPTURE_WINDOW_DAYS + ' days. Anything not captured '
    + 'inside that window is gone for good. Only platforms that publish a window get a countdown.';

  const pastTip =
    'These connections were last captured more than ' + CAPTURE_WINDOW_DAYS + ' days ago, on platforms that do not '
    + 'publish how long they keep data — so whether anything is lost is unknown.';

  const ftTip =
    'Capture dates come from the capture log; run history is kept separately. A hand capture adds no run entry, '
    + 'so the two can differ.';

  // B307 — the two headline facts that ride the collapsed summary rows. Each is
  // read off the same record its own block renders from, never re-derived, so a
  // summary can never state something its body contradicts.
  const eng = (integrity && integrity.engine) || null;
  const engFact = eng && eng.fingerprint
    ? '<span class="mono">' + escapeHtml(String(eng.fingerprint)) + '</span>'
    : '<span class="na">◇ not published</span>';

  const pastN = connections
    .filter((c) => c && c.meter && c.meter.state === 'window-unknown')
    .filter((c) => {
      const g = finiteNum(c.gapDays);
      return g !== null && g > CAPTURE_WINDOW_DAYS;
    }).length;
  /* The headline fact for the now-collapsed Capture-discipline section: how
     many connections actually have a measurable window, so the summary row
     states the section's whole size before it is opened. */
  const winN = (connections || []).filter((c) => c && c.meter && c.meter.state === 'window').length;
  const winFact = winN > 0
    ? '<b>' + nw(String(winN)) + '</b>'
    : '<span class="mono">' + nw('0') + '</span>';

  const pastFact = pastN > 0
    ? '<b>' + nw(String(pastN)) + '</b>'
    : '<span class="mono">' + nw('0') + '</span>';

  return (
    '<aside class="cnxr" data-scroll-preserve="connections-right" data-conn-right-pane="1">'
    + sect('Devices', teamTip)
    + renderDeviceRows(integrity)

    + sect('Next steps', regTip, dispFact)
    + renderDispositionRegister(connections, ctx)

    /* OWNER RULING 2026-08-20 item 6, second half: "thin the right rail's
       always-visible sections where they duplicate card data."

       `renderWindowBars` is the one section in this pane that restates the
       CARD, fact for fact: one compact bar per connection whose meter is in
       the `window` state, carrying the same elapsed/window pair, the same
       last-capture date and the same headroom the card's own capture-or-lose
       strip already draws a few hundred pixels to its left. Its value is the
       ACROSS-connections reading — all the windows at once, ranked — which is
       a second-order question, so it takes the same collapsed treatment B307
       gave the other two second-order sections rather than sitting open and
       duplicating N cards at rest.

       `renderDiscipline` is NOT folded with it: the authored rules and the
       no-cadence/no-freshness counts are the pane's own answer and appear
       nowhere on a card. It stays open, under the same head. */
    + sectd('Capture tips', winFact, winTip, renderWindowBars(connections))
    + renderDiscipline(connections)

    // ── the long tail, collapsed (B307). Both carry their whole answer on the
    // summary row, so the rail states every fact it held before at rest and
    // simply stops spending 400px of a 900px viewport restating it in rows.
    + sectd('Rule version', engFact, engTip, renderEngineBlock(integrity))
    // B301 (second pass) — the window LENGTH moved out of the kicker label and
    // onto the fact span beside the count, for the same reason the dispositions
    // count did: R6 is the one sanctioned sub-11 step and it may not carry a
    // number. The label names the condition, the R5 fact states the window it
    // is measured against and how many rows are past it — no reading is lost.
    + sectd('Long overdue', nw(CAPTURE_WINDOW_DAYS + 'd') + ' · ' + pastFact, pastTip,
      renderPastWindowUnknown(connections))

    + '<div class="paneft hz" title="' + escapeHtml(ftTip) + '">'
    + 'hand captures add no run entries, so run history and capture dates can differ</div>'
    + '</aside>'
  );
}
