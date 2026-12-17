// screens/settings/sections/sync.js — U-72 · SETTINGS §5, SYNC.
//
// CONTRACT (read-only, owner checkout):
//   /Users/jdoe/Desktop/Fanmetrics Alpha/SETTINGS-REFINED.html
//     secSync()  :644-682 — ONE panel, `Replication`, SIX rows
//     head(...)  :676-679 — verbatim copy
//     foot       :681     — "integrity incident · never suppressible"
//
// ── WHAT THIS SECTION IS, AND WHAT IT IS NOT ──────────────────────────────
// The artifact's own head line is the boundary: "What is shared between
// machines · not what is collected". Nothing on this section changes what is
// collected — the collection contract is fixed (`electron/tos-guard.js`,
// `electron/capture/contract.js`) and is not a setting anywhere in this app.
//
// ── FOUR ARCHITECTURE FACTS AND TWO OBSERVATIONS ──────────────────────────
// Rows 1, 4, 5 and 6 state facts about HOW THIS BUILD REPLICATES — the
// transport, the version-skew ruling, which two conflicts interrupt, and the
// repair strategy. They are documented decisions (`CONVERGENCE-ARCHITECTURE.md`
// §4-§5, R-P2, R16, R25, R27), not captured data, and they port as drawn with
// their provenance lines attached.
//
// Rows 2 and 3 are OBSERVATIONS about this device, and they are the two the
// port has to be careful with:
//   · row 2's "Sync now" is a real control on a real channel — the v2 sync
//     engine's own runOnce — and it renders only when that channel exists.
//     LIVE-QA CORRECTION: it used to probe and call the LEGACY team channel,
//     whose main-process gate throws unconditionally in any real install, so
//     the button was live, honest-looking and certain to fail. See
//     `adapters/settings-device-adapter.js`'s own note for why the probe and
//     the call had to move together;
//   · row 3's `not observed` is the artifact's own `◌`. Nothing in this build
//     records relay auto-pause, so the row says it has never been recorded here
//     — which is not the same claim as "confirmed running".
//     `DEVICE_GAPS.relayPause`.

import { NOT_A_CAPTURE } from '../../../components/stamp.js';
import { registerRouteActions } from '../../../core/events.js';
import {
  loadSettingsSyncVM, runSettingsSyncNow, DEVICE_GAPS,
} from '../../../adapters/settings-device-adapter.js';
import {
  loadReceivedEvidenceVM, PHASES, IMPORTED_SNAPSHOT_NOTE, LANE_CAVEAT,
} from '../../../adapters/observations-adapter.js';
import { showToast, confirmModal } from '../../../core/toast.js';
import {
  loadEditionStatus, editionsPanelFrom, publishEditionNow, checkEditionNow, fmtBytes, fmtCaptureTime, fmtAgo,
  loadEditionSyncEnabled, setEditionSyncEnabled, editionSwitchLine, writerLabelOf,
} from '../../../adapters/edition-sync-adapter.js';
import { escapeHtml } from '../../../lib.js';
import { row, panel, btn, SCOPE_TEAM, SCOPE_READONLY } from '../row.js';
import { toggle } from '../../../components/controls.js';

/* ── the six rows ─────────────────────────────────────────────────────────── */

function transportRow(vm) {
  const relay = vm ? vm.relay : null;
  const configured = relay ? relay.configured : null;
  const online = relay ? relay.online : null;

  // The transport IS Supabase in this build — that is a property of the code,
  // not a reading. Whether it is CONFIGURED on this device is a reading, and it
  // is the thing the glyph reports.
  let state = 'unset';
  if (configured === true) state = 'on';
  else if (configured === false) state = 'off';

  const reach = online === true
    ? 'The relay answered when it was last checked.'
    : (online === false
      ? 'The relay did not answer when it was last checked.'
      : 'Reachability has not been checked on this device.');

  return row({
    id: 'sy-transport',
    state,
    label: 'Transport',
    val: 'Supabase relay',
    help: `The relay carries sealed envelopes. It never sees plaintext, and it is not trusted for `
      + `ordering — ordering comes from the signed records themselves. ${reach}`,
    prov: 'The relay passes data along; it never holds a key that could open it',
  });
}

/**
 * Row 2 — the one row with a write on it.
 *
 * `btn()` returns `''` without an action, and the action is only passed when
 * `window.api.team.syncNow` exists: a "Sync now" button on a build with no sync
 * channel would be the dead affordance O18 forbids. When the channel is absent
 * the row still renders, with its stored behaviour stated — the setting is not
 * hidden.
 */
function whenRow(vm) {
  const canSync = !!(vm && vm.canSyncNow);
  const busy = !!(vm && vm.syncNow && vm.syncNow.busy);
  const last = (vm && vm.syncNow && typeof vm.syncNow === 'object') ? vm.syncNow : null;
  const outcome = last && !last.busy ? last.outcome : null;
  const message = last && last.message ? last.message : null;

  const ctl = canSync
    ? btn({
      action: 'sn-sync-now',
      label: busy ? 'Syncing…' : 'Sync now',
      disabled: busy,
      ariaLabel: 'Sync now',
    })
    : '';

  const base = 'There is no background poll. Sync follows a capture that finished on the collector '
    + 'node, a for-Artists capture you ran on this Mac, or a button you pressed. Receiving is the '
    + 'only way a non-collector device gets social data.';

  // THREE outcomes, three sentences. A skip is not a failure and it is not a
  // completed sync — "nothing was sent because this Mac is not signed in" has
  // to read as itself, or the row teaches the owner to distrust both of the
  // other two words.
  let outcomeLine = '';
  if (outcome === 'failed') {
    outcomeLine = ` The last attempt did not complete${message ? `: ${message}` : '.'}`;
  } else if (outcome === 'skipped') {
    outcomeLine = ` The last attempt did not run${message ? `: ${message}` : '.'}`;
  } else if (outcome === 'unavailable') {
    outcomeLine = ` ${message || 'This build carries no sync channel.'}`;
  } else if (outcome === 'ok') {
    outcomeLine = ' The last attempt completed.';
  }

  return row({
    id: 'sy-when',
    state: 'on',
    label: 'When sync runs',
    val: 'after each capture · manual',
    ctl,
    help: outcomeLine
      ? `${base}${outcomeLine}`
      : (canSync ? base : `${base} This build carries no sync channel, so nothing here can start one.`),
  });
}

function pausedRow() {
  return row({
    id: 'sy-paused',
    state: 'unset',
    label: 'Project paused (relay auto-pause)',
    help: `${DEVICE_GAPS.relayPause.statement} ${DEVICE_GAPS.relayPause.explanation}`,
    prov: 'Nothing in this build can watch the relay, so no state is claimed',
  });
}

function skewRow() {
  return row({
    id: 'sy-skew',
    state: 'on',
    label: 'Version skew handling',
    val: 'paused until updated · ruled 2026-08-14',
    help: 'A device behind the newest version blocks on open and pauses its own analytics until it '
      + 'updates. Per device, not the team. Capture and sync through the pause is the one sub-point '
      + 'still open — see Engine decisions, below.',
    prov: 'Set by the syncing rules this organization runs on',
  });
}

function conflictsRow() {
  return row({
    id: 'sy-conflicts',
    state: 'on',
    label: 'Conflicts that ask you',
    val: '2 kinds',
    help: 'Sticky pitch-submission resolution · persona UUID merge.',
    helpTip: 'Only those two events ever interrupt. Everything else converges by '
      + 'last-writer-wins on the field and stays silent — surfacing every merge as a “conflict” '
      + 'would train you to dismiss the two that matter.',
  });
}

function repairRow() {
  return row({
    id: 'sy-repair',
    state: 'on',
    label: 'Repair on divergence',
    val: 'Merkle descent',
    // F-14 (A1 sweep): "re-sending the namespace" named a storage container.
    // The point is the cost, and the reader can act on that.
    help: 'When two devices disagree, the repair walks down to find just the part that differs '
      + 'instead of re-sending everything.',
    prov: 'Set by the syncing rules this organization runs on',
  });
}

/* ── PANEL 2 · RECEIVED EVIDENCE (OBS-RM) ─────────────────────────────────── */
//
// WHY THIS PANEL EXISTS. `PUBLISHABLE_TABLES` is exactly `['observations']` and
// the pull transport applies crossed rows into that table — but until OBS-RM
// landed, NO read model read it. A pull-only Mac accepted a coworker's evidence,
// committed it correctly, and displayed none of it: a write-only sink. These
// rows are the first place that evidence is visible on the device that received
// it.
//
// EVERY ROW IS A READING, NOT AN ARCHITECTURE FACT — which is what separates
// this panel from `Replication` above it. Four of those six rows state how this
// build replicates; every row here states what this Mac is actually holding, so
// each one has to be able to say "nothing" and "we could not look" as different
// sentences. The adapter carries both through (`available` / `read` / `cells`)
// and the rows below never collapse them into one falsy.
//
// NO CONTROLS. Nothing here writes, and nothing here can start a sync — the one
// button on this section is `Sync now` in `Replication`, and a second door to
// the same verb is how two surfaces come to disagree about whether one ran.

/** `0` is a real zero and prints; `null` is "not read" and does not. */
function _count(n, one, many) {
  if (!Number.isInteger(n)) return null;
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Row 1 — what this Mac is holding, and where it says it came from.
 *
 * The GLYPH carries the three states the adapter distinguishes:
 *   bad    the store could not be read — NOT an empty answer
 *   unset  readable and holding nothing (the common state today: a Mac that has
 *          never pulled, and the writer's own Mac before its first projection)
 *   on     evidence is here
 */
function evidenceRow(vm) {
  if (!vm || vm.available === false) {
    return row({
      id: 'sy-evidence',
      state: 'na',
      label: 'Evidence held on this Mac',
      help: 'This build carries no channel for reading the evidence store, so this Mac cannot '
        + 'say what it is holding.',
      prov: 'v2:observations:load is absent from this build',
    });
  }
  if (vm.read !== true) {
    return row({
      id: 'sy-evidence',
      state: 'bad',
      label: 'Evidence held on this Mac',
      val: 'could not be read',
      help: 'The evidence store did not answer, so nothing below is a count of anything. '
        + 'This is not the same as holding nothing.'
        + (vm.reason ? ` The store reported: ${vm.reason}` : ''),
      prov: 'electron/v2/read-models/observations-read-model.js',
    });
  }

  const cells = vm.cells;
  const held = _count(cells, 'evidence cell', 'evidence cells');
  const history = Number.isInteger(vm.rows) && Number.isInteger(cells) && vm.rows > cells
    ? ` ${vm.rows} captures stand behind them; the older ones are kept, never overwritten.`
    : '';
  const lanes = (vm.lanes || [])
    .filter((lane) => Number.isInteger(lane.cells) && lane.cells > 0)
    .map((lane) => `${lane.cells} ${lane.label.toLowerCase()}`)
    .join(' · ');

  return row({
    id: 'sy-evidence',
    state: cells === 0 ? 'unset' : 'on',
    label: 'Evidence held on this Mac',
    val: held || 'none',
    help: cells === 0
      ? 'Nothing has been collected here and nothing has crossed from another Mac yet. The store '
        + 'was read and it is empty — that is a real answer, not a failure.'
      : `${lanes ? `${lanes}.` : ''}${history} ${LANE_CAVEAT}`,
    prov: 'electron/v2/read-models/observations-read-model.js · one row per cell, newest capture',
  });
}

/**
 * Row 2 — WHEN evidence last arrived, and on which lane.
 *
 * The stamp is `received_at`: THIS Mac's own clock, written by the write model
 * from the caller-supplied receiver clock. It is deliberately not `captured_at`
 * — the collector's clock arrives in mixed offset spellings and is the wrong
 * thing to call "when this arrived here" regardless.
 */
function arrivalRow(vm) {
  const arrival = vm && vm.read === true ? vm.latestArrival : null;
  if (!arrival) {
    return row({
      id: 'sy-evidence-arrival',
      state: 'unset',
      label: 'Newest arrival',
      val: NOT_A_CAPTURE,
      help: 'No evidence has landed on this Mac yet, so there is no arrival to date.',
    });
  }
  const laneWord = arrival.lane === 'received' ? 'from another Mac' : 'on this workspace';
  return row({
    id: 'sy-evidence-arrival',
    state: 'on',
    label: 'Newest arrival',
    val: arrival.receivedAt,
    help: `The most recent evidence to reach this Mac arrived ${laneWord}.`
      + (arrival.capturedAt ? ` It was captured at ${arrival.capturedAt}.` : '')
      + ' The arrival time is this Mac’s own clock; the capture time is the collecting Mac’s.',
    prov: 'observations.received_at · the receiver clock, never the payload’s',
  });
}

/** Row 3-5 — one row per projection phase, each able to say a real zero. */
function phaseRows(vm) {
  const read = vm && vm.read === true;
  const phases = read && vm.phases ? vm.phases : null;
  return PHASES.map((spec) => {
    const facts = phases ? phases[spec.key] : null;
    const cells = facts ? facts.cells : null;
    const has = Number.isInteger(cells) && cells > 0;
    return row({
      id: `sy-evidence-${spec.key}`,
      state: !read ? 'na' : (has ? 'on' : 'unset'),
      label: spec.label,
      val: Number.isInteger(cells) ? String(cells) : NOT_A_CAPTURE,
      help: has && facts.latestReceivedAt
        ? `${spec.note} Newest arrived ${facts.latestReceivedAt}.`
        : (read ? `${spec.note} None have arrived on this Mac.` : spec.note),
    });
  }).join('');
}

/**
 * Row 6 — REFUSED arrivals.
 *
 * A pulled row this Mac could not apply is quarantined and the cursor advances
 * PAST it, by design, so one poison row can never stall the pull. That makes the
 * quarantine ledger the only place a refused arrival is visible — a panel that
 * counted only what landed would be silent about exactly the rows worth knowing
 * about. It renders on an EMPTY store too, for the same reason.
 */
function refusedRow(vm) {
  const q = vm && vm.read === true ? vm.quarantine : null;
  if (!q) {
    return row({
      id: 'sy-evidence-refused',
      state: 'na',
      label: 'Arrivals refused',
      help: 'This Mac keeps no refusal ledger, so nothing is claimed about refused arrivals.',
    });
  }
  const rows = Number.isInteger(q.rows) ? q.rows : null;
  if (rows === 0) {
    return row({
      id: 'sy-evidence-refused',
      state: 'on',
      label: 'Arrivals refused',
      val: 'none',
      help: 'Every row that reached this Mac was applied. A refused row would be recorded here '
        + 'rather than dropped.',
      prov: 'sync_pull_quarantine · one row per refusal, with its reason',
    });
  }
  const reasons = (q.reasons || []).map((r) => `${r.code} ×${r.count}`).join(' · ');
  return row({
    id: 'sy-evidence-refused',
    state: 'bad',
    label: 'Arrivals refused',
    val: _count(rows, 'row', 'rows') || '',
    help: `Evidence reached this Mac and could not be applied, so it was recorded and skipped `
      + `rather than dropped or retried in a loop.${reasons ? ` ${reasons}.` : ''}`
      + (q.latestAt ? ` Most recent ${q.latestAt}.` : ''),
    prov: 'sync_pull_quarantine · one row per refusal, with its reason',
  });
}

/**
 * The panel. Its FOOT is the D3 honesty line, and it is the same sentence the
 * Workspace screen's import row prints — one exported constant, two surfaces,
 * so the two can never make slightly different promises about the same file.
 */
function evidencePanel(vm) {
  const read = vm && vm.read === true;
  const kick = read && Number.isInteger(vm.subjects)
    ? `${vm.subjects} ${vm.subjects === 1 ? 'subject' : 'subjects'}`
    : '';
  return panel({
    id: 'sy-evidence-panel',
    title: 'Received evidence',
    // Fix round 2026-09-25: every group states its scope (§5.9).
    scope: `${SCOPE_READONLY}. What your team’s Macs sent, as stored on this Mac.`,
    kick,
    stampText: read && vm.latestArrival ? `NEWEST ARRIVAL ${vm.latestArrival.receivedAt}` : NOT_A_CAPTURE,
    body: evidenceRow(vm) + arrivalRow(vm) + phaseRows(vm) + refusedRow(vm),
    foot: IMPORTED_SNAPSHOT_NOTE,
    footTip: 'An import copies the store as it stood at export time. Until this Mac syncs, '
      + 'everything it shows is that moment — not what the other Mac holds now.',
    src: 'From the evidence store on this Mac (migration 042), read one cell at a time by its '
      + 'newest capture.',
  });
}

/* ── THE SECTION ──────────────────────────────────────────────────────────── */

/**
 * The panel's kick line — counts, and ONLY the ones the payload carried.
 *
 * `syncedCount` of `0` is a real zero and prints; `null` prints nothing. The
 * difference matters here more than almost anywhere else on this screen: "0 of
 * 7 platforms synced" is an alarm and "we could not read the sync ledger" is
 * not, and they must never wear each other's clothes.
 */
function kickLine(vm) {
  if (!vm) return '';
  const parts = [];
  if (Number.isFinite(vm.syncedCount) && Number.isFinite(vm.platformCount)) {
    parts.push(`${vm.syncedCount} of ${vm.platformCount} platforms synced`);
  } else if (Number.isFinite(vm.syncedCount)) {
    parts.push(`${vm.syncedCount} platforms synced`);
  }
  if (Number.isFinite(vm.totalImports)) {
    parts.push(`${vm.totalImports} import${vm.totalImports === 1 ? '' : 's'}`);
  }
  return parts.join(' · ');
}

/**
 * 1.6 SETTINGS IA (2026-09-25 optimize-16 w1a): the Sync page (old id `sync`,
 * an alias of `team` now) is retired as a page.
 *   · Team › "Sync between Macs" — when sync runs, with Sync now inline.
 *   · Advanced › How sync works — transport, pause, skew, conflicts, repair
 *     and the received-evidence panel (reference, no controls).
 */
function _syncVM(vm) {
  return (vm && vm.sync && typeof vm.sync === 'object') ? vm.sync : null;
}

/** Team: the one sync row with a write on it (Sync now). */
export function syncNowRow(vm) {
  return whenRow(_syncVM(vm));
}

/** Advanced: the replication doctrine rows. */
export function syncDoctrineRows(vm) {
  const syncVM = _syncVM(vm);
  return transportRow(syncVM) + pausedRow() + skewRow() + conflictsRow() + repairRow();
}

/* ── PLAN-SYNC-1.7 U9 · EDITIONS ──────────────────────────────────────────── */

/**
 * "Share numbers with the team" — the machine-local switch (settings.editionSync).
 * Shown to every role: a writer sends after each sweep, a reader receives. Off =
 * nothing runs. `data-on` carries the value the click REQUESTS.
 */
// The role last seen this session: after the switch goes off the service reports
// role 'off', and a reader must still see words that fit a reader.
let _lastEditionRole = null;

/** { label, offHelp } for the switch, by role. Pure apart from the remembered role. */
export function editionSwitchWords(vm) {
  const role = vm && vm.editionStatus && vm.editionStatus.role;
  if (role === 'reader' || role === 'writer') _lastEditionRole = role;
  const r = role === 'reader' || role === 'writer' ? role : _lastEditionRole;
  if (r === 'reader') return { label: 'Receive the team’s data', offHelp: 'Off. This Mac is not receiving the team’s data.' };
  if (r === 'writer') return { label: 'Share numbers with the team', offHelp: 'Off. Nothing is sent or received.' };
  return { label: 'Sync with the team', offHelp: 'Off. Nothing is sent or received.' };
}

/** True when this Mac is (or, while the service says 'off', was last seen as) a receiving reader. */
export function editionIsReader(vm) {
  return editionSwitchWords(vm).label === 'Receive the team’s data';
}

export function editionSwitchRow(vm) {
  const on = !!(vm && vm.editionSyncEnabled === true);
  const busy = !!(vm && vm.editionsBusy);
  const line = on ? editionSwitchLine(vm && vm.editionStatus) : '';
  const words = editionSwitchWords(vm);
  return row({
    id: 'sy-edition-switch',
    label: words.label,
    ctl: toggle(on, { action: busy ? '' : 'sn-edition-switch', label: words.label, dataAttrs: { on: on ? 'false' : 'true' } }),
    help: line || (on ? 'Waiting for the team connection.' : words.offHelp),
  });
}

/** True when published editions are on for this Mac (writer or reader). */
export function editionsOn(vm) {
  const ed = vm && vm.editions;
  return !!(ed && (ed.role === 'writer' || ed.role === 'reader'));
}

function _editionRow(r) {
  const when = r.at ? `${fmtCaptureTime(r.at)}` : 'not yet';
  const fig = r.seq == null || r.retired ? '—' : `#${r.seq}`;
  const size = r.sizeBytes == null || r.retired ? '' : fmtBytes(r.sizeBytes);
  // FU-BOOT: a refusal because another Mac is the writer says so; an artist
  // the team removed is drawn as removed.
  const errWord = r.error === 'E_EDITION_NOT_WRITER' ? 'not the writer' : 'not applied';
  const err = r.retired
    ? '<span class="sn-ed-ret">removed by the team</span>'
    : (r.error ? `<span class="sn-ed-err" title="${escapeHtml(r.error)}">${errWord}</span>` : '');
  return '<tr class="sn-ed-r">'
    + `<th scope="row">${escapeHtml(r.label)}</th>`
    + `<td class="n">${escapeHtml(fig)}</td>`
    + `<td class="n">${escapeHtml(size)}</td>`
    + `<td>${escapeHtml(when)}${err}</td>`
    + `<td>${escapeHtml(r.device || '')}</td>`
    + '</tr>';
}

/**
 * The Editions panel: per partition, seq · size · applied (reader) or
 * published (writer) · writer device. "Check now" for a reader, "Publish now"
 * for the writer. '' when editions are off.
 */
export function editionsPanel(vm) {
  if (!editionsOn(vm)) return '';
  const ed = vm.editions;
  const reader = ed.role === 'reader';
  const busy = !!(vm.editionsBusy);
  const action = reader
    ? btn({ action: 'sn-edition-check', label: busy ? 'Checking…' : 'Check now', disabled: busy })
    : btn({ action: 'sn-edition-publish', label: busy ? 'Publishing…' : 'Publish now', disabled: busy });
  const rows = Array.isArray(ed.rows) ? ed.rows : [];
  const table = rows.length
    ? '<table class="sn-ed"><thead><tr><th scope="col">Part</th><th scope="col">Edition</th><th scope="col">Size</th>'
      + `<th scope="col">${reader ? 'Applied' : 'Published'}</th><th scope="col">From</th></tr></thead>`
      + `<tbody>${rows.map((r) => _editionRow(r)).join('')}</tbody></table>`
    : `<p class="sn-help">${escapeHtml(reader ? 'Nothing has arrived yet.' : 'Nothing published yet.')}</p>`;
  const last = reader ? ed.lastCheckAt : ed.lastPublishAt;
  const kick = last ? `${reader ? 'checked' : 'published'} ${fmtAgo(last)}` : '';
  return panel({
    id: 'sy-editions',
    title: 'Editions',
    sub: reader ? 'What has arrived from the owner’s Mac?' : 'What has this Mac published for your team?',
    scope: SCOPE_TEAM,
    kick,
    body: row({ id: 'sy-ed-act', label: reader ? `From ${ed.writerLabel || 'the owner’s Mac'}` : 'This Mac publishes', ctl: action })
      + `<div class="sn-row sn-row--table">${table}</div>`,
  });
}

/** Advanced: the received-evidence panel (hidden while editions are on). */
export function syncEvidencePanel(vm) {
  if (editionsOn(vm)) return '';
  const syncVM = _syncVM(vm);
  return evidencePanel(
    (syncVM && syncVM.evidence && typeof syncVM.evidence === 'object') ? syncVM.evidence : null,
  );
}

/** Historical name (the sync suites address it here): the doctrine + evidence. */
export function renderSyncSection(vm, _ctx) {
  return panel({
    id: 'sy-replication',
    title: 'How sync works',
    sub: 'What moves between your Macs, and what happens when they disagree?',
    scope: SCOPE_TEAM,
    kick: kickLine(_syncVM(vm)),
    body: syncNowRow(vm) + syncDoctrineRows(vm),
  }) + editionsPanel(vm) + syncEvidencePanel(vm);
}

export async function loadSyncSection(state) {
  // OBS-RM: the evidence read is DEVICE-WIDE — `null`, not the active artist.
  // "Did anything cross from another Mac" is a device question; scoping it to
  // whichever artist happens to be selected would report an empty store as a
  // fact about the device whenever that artist has no evidence yet.
  //
  // The two reads run together and each one settles on its own: an evidence
  // read that fails must not blank the replication rows, and vice versa.
  const [sync, evidence, edition, editionSyncEnabled] = await Promise.all([
    loadSettingsSyncVM(state && state.activeArtistId ? state.activeArtistId : null)
      .catch(() => null),
    loadReceivedEvidenceVM(null).catch(() => null),
    loadEditionStatus().catch(() => null),
    loadEditionSyncEnabled().catch(() => false),
  ]);
  const artists = state && state.workspace && Array.isArray(state.workspace.artists) ? state.workspace.artists : [];
  const prev = state.settingsChassis || {};
  // The transient sync-now record is REPLACED on every load, not merged: a
  // stale "syncing…" or a stale error surviving a re-entry would describe an
  // attempt that is no longer running.
  state.settingsChassis = {
    ...prev,
    sync: sync ? { ...sync, syncNow: null, evidence } : (evidence ? { evidence } : null),
    // PLAN-SYNC U9: the Editions panel's rows (null = editions off).
    editions: edition ? editionsPanelFrom(edition, { artists }) : null,
    editionSyncEnabled,
    editionStatus: edition || null,
    editionsBusy: false,
  };
}

/* ── the one write on this section ────────────────────────────────────────── */

/**
 * `sn-sync-now` — ROUTE-SCOPED to `settings`.
 *
 * A flat registration would collide with the Data screen's own sync verbs, and
 * a route-scoped lookup is what keeps two screens' identically-named actions
 * apart (the precedent this tree already runs on). The name is prefixed `sn-`
 * for the same reason: `settings-*` names are already taken on this route by
 * the live body's handlers, and shadowing one of those would silently break it.
 *
 * The busy/error record lives on the CHASSIS VM (`state.settingsChassis.sync`)
 * — the object the section renders from — so no new top-level state key and no
 * `ctxKeys` declaration in a file this unit does not own.
 */
export const syncSectionActions = {
  'sn-sync-now': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;

    const chassis = ctx.settingsChassis || {};
    const sync = chassis.sync || {};
    if (sync.syncNow && sync.syncNow.busy) return;
    // The gate is the VM's own `canSyncNow`, which the adapter derives from
    // the same channel `runSettingsSyncNow()` calls. A second, hand-written
    // probe here is exactly how the button came to advertise one channel while
    // pressing another.
    if (!sync.canSyncNow) return;

    ctx.settingsChassis = {
      ...chassis,
      sync: { ...sync, syncNow: { busy: true, outcome: null, message: null } },
    };
    if (typeof ctx._render === 'function') ctx._render();

    const result = await runSettingsSyncNow();

    const after = ctx.settingsChassis || {};
    const afterSync = after.sync || {};
    ctx.settingsChassis = {
      ...after,
      sync: {
        ...afterSync,
        syncNow: { busy: false, outcome: result.outcome, message: result.message },
      },
    };

    // The toast states the outcome in the SAME three words the row does. A
    // skip is 'info': nothing broke and nothing synced, and neither the green
    // nor the red word would be true of it.
    if (result.outcome === 'ok') showToast('success', 'Sync complete.');
    else if (result.outcome === 'skipped') {
      showToast('info', result.message ? `Sync did not run: ${result.message}` : 'Sync did not run.');
    } else {
      showToast('error', result.message ? `Sync failed: ${result.message}` : 'Sync failed.');
    }

    // A SUCCESSFUL sync changes what the ledger says, so the section reloads;
    // a skipped or failed one does not, so it only repaints with its outcome
    // stated. The reload re-runs this section's own `load`, which clears
    // `syncNow` — the toast is what carries the success, and the row goes back
    // to reporting the (now fresher) ledger.
    if (result.outcome === 'ok' && typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    else if (typeof ctx._render === 'function') ctx._render();
  },
};

async function _editionAction(ctx, eventType, call, words) {
  if (eventType && eventType !== 'click') return;
  const chassis = ctx.settingsChassis || {};
  if (chassis.editionsBusy) return;
  ctx.settingsChassis = { ...chassis, editionsBusy: true };
  if (typeof ctx._render === 'function') ctx._render();
  const r = await call();
  ctx.settingsChassis = { ...(ctx.settingsChassis || {}), editionsBusy: false };
  if (r.ok) showToast('success', words.ok);
  else if (r.status === 'skipped') showToast('info', words.skipped);
  else showToast('error', words.fail);
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  else if (typeof ctx._render === 'function') ctx._render();
}

// PLAN-SYNC U9: the Editions panel's one button per role.
syncSectionActions['sn-edition-check'] = (_t, ctx, eventType) => _editionAction(ctx, eventType, () => checkEditionNow(),
  { ok: 'Checked for new data.', skipped: 'This Mac doesn’t receive the team’s numbers.', fail: 'Couldn’t reach the team relay. Check this Mac is online, then try Check now again.' });
syncSectionActions['sn-edition-publish'] = (_t, ctx, eventType) => _editionAction(ctx, eventType, () => publishEditionNow(),
  { ok: 'Published.', skipped: 'Only the owner’s Mac publishes the team’s numbers.', fail: 'Couldn’t publish. Check this Mac is online, then try Publish now again.' });

registerRouteActions('settings', syncSectionActions);

// "Share numbers with the team": writes settings.editionSync (machine-local). The
// main process reconciles the service on the patch; the reload re-reads the status.
syncSectionActions['sn-edition-switch'] = async (target, ctx, eventType) => {
  if (eventType && eventType !== 'click') return;
  const chassis = ctx.settingsChassis || {};
  if (chassis.editionsBusy) return;
  const on = !!(target && target.dataset && target.dataset.on === 'true');
  // A reader turning this off stops ALL data arriving, and its read-only guard goes with it.
  const status = chassis.editionStatus;
  if (!on && editionIsReader({ editionStatus: status })) {
    const who = writerLabelOf(status);
    const go = await confirmModal({
      title: 'Stop receiving the team’s data?',
      message: `This Mac will stop getting updates from ${who}. The numbers on screen will stay as they are until you turn this back on.`,
      confirmLabel: 'Stop receiving', cancelLabel: 'Keep receiving', tone: 'danger',
    });
    if (!go) return;
  }
  ctx.settingsChassis = { ...chassis, editionsBusy: true };
  if (typeof ctx._render === 'function') ctx._render();
  const r = await setEditionSyncEnabled(on);
  ctx.settingsChassis = { ...(ctx.settingsChassis || {}), editionsBusy: false };
  if (!r.ok) showToast('error', 'Couldn’t change that setting.');
  if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  else if (typeof ctx._render === 'function') ctx._render();
};
registerRouteActions('settings', { 'sn-edition-switch': syncSectionActions['sn-edition-switch'] });
