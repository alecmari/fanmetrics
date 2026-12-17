// screens/settings/sections/data.js — U-73 · SETTINGS §7, DATA & STORAGE.
//
// CONTRACT (read-only, owner checkout):
//   /Users/jdoe/Desktop/Fanmetrics Alpha/SETTINGS-REFINED.html
//     CENSUS      :819-822  — the eight-platform row census
//     secData()   :824-887  — FOUR panels
//                             1 Retention          4 rows
//                             2 Local store        4 rows
//                             3 Row census         8 `.cen` entries
//                             4 Export             4 rows
//     head(...)   :876-879  — verbatim head copy
//
// ── D-12 IS NOW HALF CLOSED (1.5.2) ───────────────────────────────────────
// When this file was written there was no read model for on-disk store size
// and none for a per-platform row census, so BOTH sets of figures were the
// dated 2026-07-06 sweep in `docs/v5-redesign/DATA-INVENTORY.md`, and
// `Store size on this device today` rendered `◌ not captured`.
//
// The DISK half is closed. `window.api.storage.census()` walks this app's
// folder on demand and reports bytes and file counts per category, so the
// `On this disk` panel below is a LIVE COUNT taken on this Mac — with the
// instant it was taken printed beside it, a recount button, and its own
// loading and failure states. The dated `310 MB` literal is gone with the
// row it sat on; nothing in this file prints a stale byte figure any more.
//
// The ROW half is NOT closed and is not faked. Nothing recounts
// `raw_scrape_results` per platform, so the row counts and the per-platform
// census below remain the 2026-07-06 sweep and keep the whole of D-12's
// original discipline: a single frozen constant carrying its own date, and
// EVERY consumer printing that date — the panel kick, the row provenance and
// the row help. There is still no code path by which a CENSUS number reaches
// a face without the date it was counted on; the live disk figures are a
// different kind of fact and carry their own, much fresher, stamp.
//
// ── WHAT IS REAL HERE ─────────────────────────────────────────────────────
//   · Disk usage                   ← `window.api.storage.census()`, on demand,
//     kicked when this section is OPENED (never on the Settings route's first
//     paint — the walk is real work and the preload contract says so).
//   · Analytics history retention  ← `settings.analyticsRetentionDays`, a real
//     stored value with a real patch channel. This is the section's one
//     `sel()`, and the glyph reports the STORED state (`●` a horizon is
//     stored · `◌` never set), not the artifact's fixed `◌`. D-U73-1.
//   · Auto-sync to Google Sheets   ← `settings.sheetsAutoSyncEnabled` +
//     `window.api.sheets.autoSyncToggle()`. A real switch on a real channel.
// Everything else on this section is either a documented architecture fact
// (rows 2-4 of Retention, rows 1-2 of Export) or the dated census above.

import { escapeHtml, PLATFORM_META, platformGlyph, relativeLabel } from '../../../lib.js';
import { exact } from '../../../adapters/_shared/format.js';
import { registerRouteActions } from '../../../core/events.js';
import {
  SETTINGS_GAPS,
  loadStorageCensusVM,
  pruneStorageBackups,
  PRE_MIGRATION_KEEP,
} from '../../../adapters/settings-adapter.js';
import { row, panel, tog, sel, btn, how, unreadRow, readSettings, SCOPE_MAC } from '../row.js';
import { resolveSettingsSection } from '../rail.js';
import { navigateTo } from '../../../router/index.js';

/**
 * THE DATED CENSUS. One constant, one date, and the date travels with the
 * numbers everywhere they are printed.
 *
 * `iso` is not decoration — it is the reason these literals are allowed to
 * exist at all under L2. A future edit that adds a figure here without a date
 * on its face is the defect this shape exists to make visible.
 *
 * Source: docs/v5-redesign/DATA-INVENTORY.md — read-only live DB sweep,
 * 2026-07-06 UTC. Restated in SETTINGS-REFINED.html:819-822 / :858-869.
 */
export const STORE_CENSUS = Object.freeze({
  iso: '2026-07-06',
  // `storeBytesLabel: '310 MB'` WAS HERE and is deliberately gone (1.5.2).
  // Disk size is measured now, so a dated byte literal has nowhere honest to
  // render: it would sit inches from a live count of the same thing.
  scrapeResultRows: 1163,
  dailySnapshotRows: 2291,
  migrationsApplied: 37,
  platforms: Object.freeze([
    Object.freeze({ key: 'instagram', rows: 321 }),
    Object.freeze({ key: 'facebook', rows: 314 }),
    Object.freeze({ key: 'tiktok', rows: 247 }),
    Object.freeze({ key: 'youtube', rows: 107 }),
    Object.freeze({ key: 'youtubemusic', rows: 61 }),
    Object.freeze({ key: 'spotify', rows: 47 }),
    Object.freeze({ key: 'soundcloud', rows: 33 }),
    Object.freeze({ key: 'twitch', rows: 33 }),
  ]),
});

/** The census date, in the one phrasing every row on this section uses. */
const CENSUS_STAMP = `census ${STORE_CENSUS.iso} UTC`;

/**
 * The four retention horizons the app actually stores, mirroring the live
 * body's own `RETENTION_OPTIONS` (screens/data/sections/collect.js:320) so the
 * two surfaces cannot offer different horizons for the same stored key.
 * `''` is Forever, and Forever is the stored default.
 */
const RETENTION_OPTIONS = Object.freeze([
  Object.freeze({ value: '', label: 'Forever (default)' }),
  Object.freeze({ value: '365', label: 'Last 1 year' }),
  Object.freeze({ value: '180', label: 'Last 180 days' }),
  Object.freeze({ value: '90', label: 'Last 90 days' }),
]);

function _settings(vm) {
  // A failed read arrives as `{}`; that is "not read", never "all defaults".
  return readSettings(vm && vm.settings);
}

/* ── panel 1 · Retention ──────────────────────────────────────────────────── */

/**
 * Row 1 — the section's one real select.
 *
 * The glyph is a reading, not a decoration: `●` when a horizon is stored, `◌`
 * when the key has never been set (Forever is what is in force, and it is in
 * force BECAUSE nothing was ever stored). `—` when the settings bundle itself
 * did not answer, because "we could not read your retention setting" and
 * "you never set one" are different claims and must not wear each other's
 * glyph.
 */
function retentionRow(vm) {
  const s = _settings(vm);
  if (!s) return unreadRow({ id: 'da-retention', label: 'Run and health log retention' });

  const stored = s.analyticsRetentionDays;
  const current = (stored == null || stored === '') ? '' : String(stored);

  return row({
    id: 'da-retention',
    state: current === '' ? 'unset' : 'on',
    label: 'Run and health log retention',
    ctl: sel({
      action: 'sn-set-retention',
      options: RETENTION_OPTIONS,
      current,
      ariaLabel: 'Run and health log retention',
      label: 'Run and health log retention',
    }),
    help: current === ''
      ? 'Never changed — Forever is the default and it is what is in force. This setting bounds the '
        + 'run-history and health-event logs only. Captured snapshot and comment files are retained '
        + 'indefinitely for data safety.'
      : `A horizon of ${current} days is stored for the run-history and health-event logs. `
        + 'Captured snapshot and comment files are retained indefinitely for data safety; changing '
        + 'this setting does not delete them.',
    prov: 'Kept on this Mac',
  });
}

/**
 * Row 2 — RETENTION IS NOT COVERAGE. The distinction the reduced sketch lost
 * with the whole section, and the port map names it as a must-port:
 * "retention governs how long a captured row is KEPT, never whether a missed
 * day can be fetched back."
 */
function rollingWindowRow() {
  return row({
    id: 'da-rolling',
    state: 'na',
    label: 'Rolling-window sources — capture or lose',
    val: 'no setting',
    help: 'A missed window is gone at the source — no setting here recovers it.',
    helpTip: 'Several platforms only expose a rolling window of recent days and publish nothing '
      + 'behind it. If no capture lands inside that window, the period is gone at the source. '
      + 'Retention governs how long a captured row is KEPT, never whether a missed day can be '
      + 'fetched back. This is why a gap on the coverage strip is permanent rather than pending, '
      + 'and why the collector missing a week costs a week.',
    prov: 'window length is a per-platform fact, not a stored value — this screen does not assert one',
  });
}

function namespaceRecordsRow() {
  return row({
    id: 'da-ns-records',
    state: 'pend',
    // F-14 (A1 sweep): was 'Per-namespace retention records'.
    label: 'Retention agreed across devices',
    tag: 'planned',
    val: 'not shipped',
    help: 'Retention is heading toward signed records that sync like everything else — so a horizon '
      + 'agreed on one machine is the same horizon on all of them. Today the setting above applies '
      + 'to this device only.',
    prov: 'Set by the retention rules this organization runs on',
  });
}

/**
 * Row 4 — UNRULED (O5, §11.2). The proposal is recorded; no control is
 * offered, because a control here would present the choice as already made.
 */
function retentionAuthorityRow() {
  return row({
    id: 'da-authority',
    state: 'pend',
    label: 'Retention authority',
    tag: 'decision pending',
    val: 'owner identity key',
    help: 'Who is allowed to shorten the horizon. Proposed: the owner identity key, recoverable by '
      + `wordlist, with snapshot-quorum emergency regenesis. ${SETTINGS_GAPS.unruledDecision.explanation}`,
    prov: 'Waiting on a decision that has not been taken',
  });
}

/* ── panel 2 · On this disk — THE LIVE CENSUS ─────────────────────────────── *
 *
 * THE STATE LIVES IN TWO MODULE CELLS, not on the chassis VM, and the reason is
 * the chassis VM's own lifecycle: `handlers.js` REPLACES `state.settingsChassis`
 * wholesale on every Settings route pass (`loadSettingsChassisVM()`), so a
 * census parked on it would be thrown away and re-walked every time the owner
 * flipped a switch on this section. The walk is real work. The cells survive
 * that replacement; `_publish()` copies them back onto the freshly-built VM so
 * the render still reads its data from exactly one place — the object it was
 * handed. Same posture as team.js's one-time-token cell, for the same reason:
 * the chassis is a per-pass fact and this is not.
 */

// { phase: 'loading'|'ready'|'error', vm, error } — `null` means never asked.
let _disk = null;
// { phase: 'confirm'|'running'|'done'|'error', result, error } — `null` = idle.
let _prune = null;
// C1: a plain counter, bumped by every action that changes `_prune` on the
// owner's word (arm, cancel, confirm) and by re-entering the section. A prune
// in flight captures the token BEFORE its awaits; if the token has moved by
// the time an await returns, some other action already spoke for the cell and
// this stale continuation must not overwrite it.
let _gen = 0;

function _publish(state) {
  if (!state || typeof state !== 'object') return;
  const prev = (state.settingsChassis && typeof state.settingsChassis === 'object')
    ? state.settingsChassis
    : {};
  state.settingsChassis = { ...prev, dataStorage: _disk, dataPrune: _prune };
}

/**
 * A repaint from a promise that may outlive the section. If the owner has left
 * Data & storage by the time the walk finishes, the numbers are still stored on
 * the cell for their next visit — but nothing repaints on their behalf, because
 * a render triggered by a screen they are no longer looking at is how a scroll
 * position dies under someone's cursor.
 */
function _repaint(state) {
  if (!state || state.route !== 'settings' || resolveSettingsSection(state.settingsSectionId) !== 'data') return;
  if (typeof state._render === 'function') state._render();
}

async function _runCensus(state) {
  _disk = { phase: 'loading', vm: null, error: null };
  _publish(state);
  // C2: publishing the loading cell is not enough on its own. The FIRST call
  // into this section (loadDataSection, not awaited) paints the counting
  // state for free because the section's OWN render runs right after this
  // returns — but a click on "Count again" runs through `dispatch()`, which
  // only repaints once the whole async handler settles. Without an explicit
  // repaint here, the button click has no visible effect until the walk
  // finishes. This mirrors the house pattern in sync.js's `sn-sync-now`: set
  // the busy cell, publish it, THEN repaint, before awaiting the async work.
  _repaint(state);
  const vm = await loadStorageCensusVM();
  _disk = vm.ok
    ? { phase: 'ready', vm, error: null }
    : { phase: 'error', vm: null, error: vm.error };
  _publish(state);
  _repaint(state);
}

/**
 * loadDataSection(state) — the registry's data door for §7.
 *
 * ON DEMAND MEANS ON DEMAND. This runs when Data & storage is the ACTIVE
 * section (view.js's `loadSettingsSection` runs only the active one), never on
 * the Settings route's first paint from some other section — which is the exact
 * contract `preload.js` states for `storage.census`.
 *
 * It does NOT await the walk. Awaiting it would hold the rail move hostage to a
 * whole-folder count with no feedback on screen; instead the cell goes to
 * `loading`, this returns, the section paints its counting state, and the
 * repaint above lands the numbers. A section that has already counted is not
 * re-walked (the cached reading is republished as-is), and a section whose last
 * attempt FAILED is not retried on a loop either — the owner asks again with
 * `Count again`, which is a choice, not a timer.
 */
export async function loadDataSection(state) {
  _prune = null;
  _gen += 1;
  _publish(state);
  // Any cell at all — loading, counted, or failed — means this section has
  // already asked. Only "never asked" starts a walk from here.
  if (_disk) return;
  // Deliberately NOT awaited. `_runCensus` sets the loading cell and publishes
  // it before its first await, so the paint this loader returns into already
  // shows the counting state; the numbers land on the repaint.
  const walk = _runCensus(state);
  if (walk && typeof walk.catch === 'function') walk.catch(() => { /* the cell carries the failure */ });
}

/** Test seam only — drops both cells so a suite starts from "never asked". */
export function _resetDataSectionState() {
  _disk = null;
  _prune = null;
  _gen = 0;
}

function _disk_(vm) {
  return (vm && typeof vm === 'object' && vm.dataStorage && typeof vm.dataStorage === 'object')
    ? vm.dataStorage
    : null;
}

function _prune_(vm) {
  return (vm && typeof vm === 'object' && vm.dataPrune && typeof vm.dataPrune === 'object')
    ? vm.dataPrune
    : null;
}

function _sizeAndFiles(bytesLabel, files) {
  const f = exact(files);
  if (bytesLabel && f) return `${bytesLabel} · ${f} ${f === '1' ? 'file' : 'files'}`;
  if (bytesLabel) return bytesLabel;
  return 'not counted';
}

const RECOUNT_LABEL = 'Count again';

function recountRow(busy) {
  return row({
    id: 'da-disk-recount',
    state: 'na',
    label: 'Recount',
    ctl: btn({
      action: 'sn-census-refresh',
      label: busy ? 'Counting…' : RECOUNT_LABEL,
      ariaLabel: 'Count storage on this device again',
      tone: 'ghost',
      disabled: !!busy,
    }),
    help: 'Walks this app’s folder and adds up what is in it. Nothing is opened, moved or deleted — '
      + 'the count reads sizes only, and it never follows an alias out of the folder.',
  });
}

/**
 * The category bars. Same `.sn-cen` grammar as the platform census further
 * down the section, so two lists of the same shape read as the same kind of
 * thing. The bar's width is a share of the measured total and nothing else; a
 * category with no measured byte figure gets NO bar rather than a zero-width
 * one, because a bar at zero claims a measurement of zero.
 */
function categoryBars(categories) {
  if (!Array.isArray(categories) || categories.length === 0) return '';
  // "Other files" is printed once, as its own row below (with its explanation).
  return categories.filter((c) => c.key !== 'other').map((c) => {
    const w = (typeof c.share === 'number' && Number.isFinite(c.share))
      ? Math.max(0, Math.min(1, c.share)).toFixed(3)
      : null;
    // Provenance for the one category (currently `logs`) whose bytes are
    // summed from a real directory OUTSIDE this app's counted folder — see
    // settings-adapter.js's `_shapeCategory`. Absent field → no element at
    // all, same "typed absent, not a fabricated blank" rule as the rest of
    // this screen. The path is external text and is escaped like any other.
    const prov = (typeof c.externalPath === 'string' && c.externalPath)
      ? `<span class="sn-cenprov">Also counted from outside this folder · ${escapeHtml(c.externalPath)}</span>`
      : '';
    return '<div class="sn-cen">'
      + `<span class="sn-cenlabel">${escapeHtml(c.label)}</span>`
      + `<span class="sn-cencount">${escapeHtml(_sizeAndFiles(c.bytesLabel, c.files))}</span>`
      + prov
      + (w === null ? '' : `<span class="sn-cenbar" style="--w:${escapeHtml(w)}"></span>`)
      + '</div>';
  }).join('');
}

/**
 * The BACKUPS rows — the one category with a prune path, and the only control
 * in this panel that changes anything on disk.
 *
 * THE GATE IS THE PAYLOAD'S, not this file's opinion: `prunable` comes from
 * census.js's own `PRUNABLE_CATEGORIES`, and the button appears only when there
 * are MORE pre-migration snapshots than retention keeps. Below that floor a
 * prune would delete nothing, and a button that cannot do anything is a dead
 * affordance (O18) even when the channel behind it is real.
 *
 * The prune itself is argument-free — `backup.js` owns the policy. This screen
 * asks; it does not set a keep value.
 */
function backupRows(cat, prune) {
  if (!cat) return '';
  const count = (typeof cat.preMigrationCount === 'number') ? cat.preMigrationCount : null;
  const eligible = cat.prunable === true && count !== null && count > PRE_MIGRATION_KEEP;

  const countRow = row({
    id: 'da-backups-pre',
    state: count === null ? 'unset' : 'on',
    label: 'Pre-migration snapshots',
    val: count === null ? 'not counted' : `${exact(count)}`,
    help: count === null
      ? 'The count of pre-migration snapshots did not come back on this pass, so none is shown.'
      : `Written automatically before a schema migration. Retention keeps the newest `
        + `${PRE_MIGRATION_KEEP}; ${count > PRE_MIGRATION_KEEP
          ? `${exact(count - PRE_MIGRATION_KEEP)} older than that can be pruned`
          : 'there is nothing older than that to prune'}.`,
    prov: 'Counted in this app’s backups folder',
  });

  const phase = prune ? prune.phase : null;

  let controlRow = '';
  if (phase === 'running') {
    controlRow = row({
      id: 'da-backups-prune',
      state: 'pend',
      label: 'Prune old pre-migration backups',
      val: 'pruning…',
      help: 'Deleting the pre-migration snapshots older than the ones retention keeps.',
    });
  } else if (phase === 'confirm' && eligible) {
    controlRow = row({
      id: 'da-backups-prune',
      state: 'pend',
      label: 'Prune old pre-migration backups',
      ctl: btn({
        action: 'sn-prune-confirm',
        label: 'Delete them',
        ariaLabel: 'Delete the old pre-migration backups',
        tone: 'danger',
      }) + btn({
        action: 'sn-prune-cancel',
        label: 'Cancel',
        ariaLabel: 'Cancel pruning old pre-migration backups',
        tone: 'ghost',
      }),
      help: `This deletes pre-migration snapshots permanently, keeping the newest ${PRE_MIGRATION_KEEP}. `
        + 'Nothing else in this folder is touched, and your own files are never eligible.',
    });
  } else if (eligible) {
    controlRow = row({
      id: 'da-backups-prune',
      state: 'on',
      label: 'Prune old pre-migration backups',
      ctl: btn({
        action: 'sn-prune-backups',
        label: 'Prune old pre-migration backups',
        ariaLabel: 'Prune old pre-migration backups',
      }),
      help: `Asks first. Keeps the newest ${PRE_MIGRATION_KEEP} and deletes only older snapshots this `
        + 'app wrote itself.',
    });
  }

  let outcomeRow = '';
  if (phase === 'done' && prune.result) {
    const r = prune.result;
    const deleted = typeof r.deleted === 'number' ? r.deleted : null;
    // 0 deleted SAYS 0 deleted. A prune that removed nothing is a real outcome
    // and the row that reports it must not round itself up into a success.
    const val = deleted === null
      ? 'outcome not reported'
      : (deleted === 0 ? 'nothing deleted' : `${exact(deleted)} deleted`);
    const parts = [];
    if (typeof r.scanned === 'number') parts.push(`${exact(r.scanned)} scanned`);
    if (typeof r.kept === 'number') parts.push(`${exact(r.kept)} kept`);
    if (typeof r.deleted === 'number') parts.push(`${exact(r.deleted)} deleted`);
    if (typeof r.failed === 'number') parts.push(`${exact(r.failed)} could not be deleted`);
    if (typeof r.skipped === 'number' && r.skipped > 0) parts.push(`${exact(r.skipped)} skipped`);
    if (typeof r.invalid === 'number' && r.invalid > 0) parts.push(`${exact(r.invalid)} unrecognised`);
    outcomeRow = row({
      id: 'da-backups-outcome',
      state: (typeof r.failed === 'number' && r.failed > 0) ? 'bad' : 'on',
      label: 'Last prune',
      val,
      help: parts.length ? `${parts.join(' · ')}.` : 'The prune reported no counts.',
      prov: 'Reported by the prune that just ran on this Mac',
    });
  } else if (phase === 'error') {
    outcomeRow = row({
      id: 'da-backups-outcome',
      state: 'bad',
      label: 'Last prune',
      val: 'did not run',
      help: prune && prune.error ? String(prune.error) : 'The prune did not report an outcome.',
      prov: 'Reported by this Mac',
    });
  }

  return countRow + controlRow + outcomeRow;
}

/**
 * The OTHER bucket — read-only, permanently.
 *
 * These are files this app has no record of creating and no category for —
 * that is all the census can honestly claim about them. It is NOT a claim
 * that the owner put them there by hand: the census does not know who or what
 * created an unrecognised file, only that it is not part of this app's own
 * inventory (see electron/v2/storage/census.js's `runtime` category for the
 * Chromium/Electron artifacts that ARE recognised and excluded from here).
 * The app counts what lands here so the total is honest and does nothing else
 * with it. There is deliberately NO action on any row here, and no code path
 * in this file that could grow one: the census marks them `notManagedByApp`,
 * and this is the surface that says so out loud.
 *
 * Every name is external text and is escaped by `row()`'s own `pr()` — a file
 * whose name is markup renders as its name, not as markup.
 */
function otherFilesRows(cat) {
  if (!cat) return '';
  const entries = Array.isArray(cat.entries) ? cat.entries : [];
  const omitted = (typeof cat.entriesOmitted === 'number' && cat.entriesOmitted > 0)
    ? cat.entriesOmitted
    : 0;

  const note = row({
    id: 'da-other-note',
    state: 'na',
    label: 'Other files',
    val: _sizeAndFiles(cat.bytesLabel, cat.files),
    help: 'Reported, never managed.',
    tip: 'Not part of this app’s inventory: this app reports them and never touches them. They are '
      + 'counted so the total is honest, and that is the whole of it: nothing on this screen moves, '
      + 'prunes or deletes them, and nothing here ever will.',
  });

  if (entries.length === 0 && omitted === 0) {
    return note + row({
      id: 'da-other-empty',
      state: 'na',
      label: 'Loose files',
      val: 'none',
      help: 'The count found no files in this folder outside this app’s own inventory.',
    });
  }

  const list = entries.map((e, i) => row({
    id: `da-other-${i + 1}`,
    state: 'na',
    label: e.name,
    val: e.bytesLabel || 'not sized',
    help: e.isSymlink
      ? 'An alias. It is listed but never followed, and its target is not counted here.'
      : '',
  })).join('');

  const more = omitted > 0
    ? row({
      id: 'da-other-more',
      state: 'na',
      label: 'Not listed',
      val: `${exact(omitted)} more`,
      help: 'Counted in the total above, but not listed individually on this pass.',
    })
    : '';

  return note + list + more;
}

/**
 * The panel. FOUR STATES, and each one says which it is:
 *   never asked  ◌ not counted        (with the button that counts)
 *   counting     ◌ counting…
 *   counted      ● the real figures    (with the instant they were taken)
 *   failed       ▲ what went wrong     (with the button that tries again)
 */
function diskPanel(vm) {
  const d = _disk_(vm);
  const phase = d ? d.phase : null;

  if (phase === 'ready' && d.vm) {
    const c = d.vm;
    const cats = Array.isArray(c.categories) ? c.categories : [];
    const backups = cats.find((x) => x.key === 'backups') || null;
    const other = cats.find((x) => x.key === 'other') || null;
    const anyTruncated = c.truncated || cats.some((x) => x.truncated);
    // C1: a prune deletes files this same count is about to report on. While
    // one is running, "Count again" must not be clickable — a click here
    // could kick off a second walk racing the post-prune recount, or clobber
    // the outcome the owner is waiting on.
    const prune = _prune_(vm);
    const pruneRunning = !!prune && prune.phase === 'running';

    // The Logs category can carry bytes summed from a REAL directory outside
    // `c.root` (census.js:690 walks the OS log folder because electron-log
    // never writes inside userData). When that is true, "everything in this
    // app's folder" is not an honest description of the total any more — say
    // so instead of letting the folder-only claim stand while the number
    // includes bytes that are not in that folder.
    const logsExternal = cats.find((x) => typeof x.externalPath === 'string' && x.externalPath);

    const totalRow = row({
      id: 'da-disk-total',
      state: 'on',
      label: logsExternal
        ? 'This app’s folder, plus its log folder'
        : 'Everything in this app’s folder',
      val: _sizeAndFiles(c.totalLabel, c.totalFiles),
      help: anyTruncated
        ? 'Partial count — the walk was capped before it reached the end of the folder, so this is a '
          + 'floor, not a total. Everything below is at least this large and may be larger.'
        : (logsExternal
          ? 'Adds up every file this app keeps on this Mac: everything in this app’s folder, plus the '
            + 'log files it writes to a separate folder outside it, in the categories below.'
          : 'Adds up every file this app keeps on this Mac, in the categories below.'),
      prov: c.root ? `Measured on this Mac · ${c.root}` : 'Measured on this Mac',
    });

    const truncRow = anyTruncated
      ? row({
        id: 'da-disk-truncated',
        state: 'na',
        label: 'Partial count — walk capped',
        val: 'incomplete',
        help: c.limits && c.limits.maxEntries && typeof c.limits.maxDepth === 'number'
          ? `The walk stops after ${exact(c.limits.maxEntries)} entries or ${exact(c.limits.maxDepth)} `
            + 'levels deep so it can never hang. It hit one of those, so the figures above are floors.'
          : 'The walk stopped at its own cap, so the figures above are floors rather than totals.',
        prov: 'Reported by the count itself',
      })
      : '';

    return panel({
      id: 'da-disk-panel',
      title: 'On this disk', sub: 'How much space does the app use here, and what can be cleared?', scope: SCOPE_MAC,
      // relativeLabel() is the tree's one relative-time reading and it is
      // composed HERE rather than in the adapter, so the age re-reads on every
      // repaint instead of freezing at the instant the payload was shaped —
      // and so the adapter keeps its no-wall-clock law (RUL-08).
      kick: `counted ${relativeLabel(c.generatedAt, 'at an unknown time')}`,
      body: totalRow + categoryBars(cats) + truncRow
        + backupRows(backups, prune)
        + otherFilesRows(other)
        + recountRow(pruneRunning),
      more: 'The census reads file sizes. It does not open a file, follow an alias out of the '
        + 'folder, or send anything anywhere.',
      src: 'From a live count of this app’s folder on this Mac, taken when you opened this section.',
    });
  }

  if (phase === 'loading') {
    return panel({
      id: 'da-disk-panel',
      title: 'On this disk', sub: 'How much space does the app use here, and what can be cleared?', scope: SCOPE_MAC,
      kick: 'counting…',
      body: row({
        id: 'da-disk-total',
        state: 'unset',
        label: 'Everything in this app’s folder',
        val: 'counting…',
        help: 'Walking the folder and adding up what is in it. Nothing is shown until the count '
          + 'finishes, because a partial running total would read as a result.',
      }) + recountRow(true),
    });
  }

  if (phase === 'error') {
    return panel({
      id: 'da-disk-panel',
      title: 'On this disk', sub: 'How much space does the app use here, and what can be cleared?', scope: SCOPE_MAC,
      kick: 'count failed',
      body: row({
        id: 'da-disk-total',
        state: 'bad',
        label: 'Everything in this app’s folder',
        val: 'not counted',
        help: d && d.error
          ? `The count did not finish: ${String(d.error)} Nothing is shown rather than a partial `
            + 'figure presented as a total.'
          : 'The count did not finish, and nothing is shown rather than a partial figure presented '
            + 'as a total.',
        prov: 'Reported by this Mac',
      }) + recountRow(false),
    });
  }

  return panel({
    id: 'da-disk-panel',
    title: 'On this disk', sub: 'How much space does the app use here, and what can be cleared?', scope: SCOPE_MAC,
    kick: 'not counted',
    body: row({
      id: 'da-disk-total',
      state: 'unset',
      label: 'Everything in this app’s folder',
      val: 'not counted',
      help: 'Counting walks this app’s whole folder, so it runs when you ask rather than on every '
        + 'visit. Nothing has been counted on this pass.',
    }) + recountRow(false),
  });
}

/* ── panel 2 · Local store (the DATED row counts) ─────────────────────────── */

function localStoreRows() {
  return row({
    id: 'da-store',
    state: 'on',
    label: 'Local store',
    val: 'fanmetrics.sqlite',
    help: 'In Application Support. Integrity quick-check passed at the last census; '
      + `${STORE_CENSUS.migrationsApplied} schema migrations applied. How much space it takes today `
      + 'is counted live in the panel above — this row carries only what the census recorded.',
    prov: `${CENSUS_STAMP} · counted, never altered`,
  })
  + row({
    id: 'da-scrape-rows',
    state: 'on',
    label: 'Collected sweep and capture pages',
    val: `${exact(STORE_CENSUS.scrapeResultRows)} rows`,
    help: 'Across 8 platforms, two lanes per social platform: a profile lane and a comments lane. '
      + 'The social rows were swept on the owner’s Mac and arrived here by sync — this store '
      + `holds them, it did not collect them. Counted at the ${CENSUS_STAMP}.`,
    prov: `${CENSUS_STAMP} · the pages exactly as collected`,
  })
  + row({
    id: 'da-snapshot-rows',
    state: 'on',
    label: 'Daily snapshots',
    val: `${exact(STORE_CENSUS.dailySnapshotRows)} rows`,
    help: `Counted at the ${CENSUS_STAMP}, like every other figure in this panel.`,
    prov: `${CENSUS_STAMP} · one row per account per day`,
  })
  // `da-store-today — ◌ not captured` WAS HERE. It said "this screen does not
  // measure the file", and this screen measures the file now: the panel above
  // is a live walk of the folder that file lives in. The row is retired rather
  // than reworded, because the fact it existed to withhold is now shown in
  // full a few inches higher up. What survives of D-12 is the ROW half, and
  // that is what the row below names.
  + row({
    id: 'da-row-recount',
    state: 'unset',
    label: 'Row counts on this device today',
    val: 'not recounted',
    help: `${SETTINGS_GAPS.storeCensus.explanation} Disk usage is measured live in the panel above; `
      + 'these row figures are not, so they keep the date they were counted on.',
    prov: 'Nothing in this build recounts stored rows, so no fresher figure is claimed',
  });
}

/* ── panel 3 · Row census by platform ─────────────────────────────────────── */

/**
 * The census bars.
 *
 * NO ENTRY ANIMATION AND NO INDEX LADDER. The artifact gives each bar an
 * `animation-delay: calc(var(--i)*45ms + 140ms)` cascade; that is a mount
 * stagger, which `tests/v5-design-gate.test.js` check 11 bans and which U-70
 * already refused for the same reason (D-U70-3). The bar's width is a static
 * `--w` scale factor, so the panel reads identically and animates nothing.
 *
 * `--w` is a computed ratio, printed to three decimals — a number this file
 * derives from its own frozen constant, never interpolated user text. Every
 * OTHER interpolation here (the platform key, its display name, the count) is
 * escaped, including the ones that come from a table in this same file: the
 * escaping boundary is the render site, not the data's origin story.
 */
function censusBars() {
  const max = STORE_CENSUS.platforms.reduce((m, c) => (c.rows > m ? c.rows : m), 0);
  if (!(max > 0)) return '';
  return STORE_CENSUS.platforms.map((c) => {
    const meta = PLATFORM_META[c.key];
    const name = meta && meta.name ? meta.name : c.key;
    const w = (c.rows / max).toFixed(3);
    return '<div class="sn-cen">'
      + `<span class="sn-cenbar" style="--w:${escapeHtml(w)}"></span>`
      + `<span class="sn-cenmark">${platformGlyph(c.key, 16)}</span>`
      + `<span class="sn-cenlabel">${escapeHtml(name)}</span>`
      + `<span class="sn-cencount">${escapeHtml(String(exact(c.rows)))}</span>`
      + '</div>';
  }).join('');
}

/* ── panel 4 · Export ─────────────────────────────────────────────────────── */

/* ── EXPORT & BACKUPS, GOOGLE SHEETS ───────────────────────────────────────
   1.6 (2026-09-25 optimize-16 w1a). Google Sheets lives in ONE place now: the
   credentials row (moved from API connections), the auto-sync switch and Sync
   now sit together, and "Sync now" is disabled until a spreadsheet ID is set.
   DELETED: the "Spreadsheet export" row (no control, and the claim it made —
   per-tab include filters — describes no control on this page) and "Import
   history" (a hardcoded sentence about one June import). */

/**
 * What an export carries (spec §5.9 "export contents"), checked against
 * electron/workspace-transfer.js: the bundle is fanmetrics.sqlite (which
 * holds the Journal's notes and tasks in journal_notes, and the release
 * windows and spans hidden on charts from migration 059), the legacy JSON
 * stores, settings.sanitized.json, and board.json — this Mac's Today layout
 * and pins, handed in by the renderer (decision 18, unit 1.5; both export
 * doors go through pins-adapter exportWorkspaceWithBoard). `Local Storage`
 * itself is still excluded, so every other window-kept layout (list and pane
 * widths) stays on this Mac.
 * 2026-09-25 store audit M2: the earlier sentence said the Today board stays
 * on this Mac, which stopped being true when board.json shipped.
 */
export const EXPORT_CONTENTS = 'A workspace export holds this Mac’s whole local database — every '
  + 'artist, account, reading, post, release and pitch, and every Journal note and task — plus your '
  + 'settings without passwords, keys or sign-ins, and this Mac’s Today layout and pins. Other layout '
  + 'kept in the app window, like list widths, stays on this Mac.';

function reportExportRow() {
  return row({
    id: 'da-report-export',
    label: 'Reports',
    ctl: btn({ action: 'sn-open-export', label: 'Open Reports', ariaLabel: 'Open Reports' }),
    help: 'PDF and Excel exports are made from a report, so what you preview is what ships.',
  });
}

/**
 * §5.9 "export folder". There is no stored export folder in this build: every
 * export the owner starts goes through a save window (electron/ipc-handlers.js
 * `_showSaveDialogVisible`: report, workspace and backup exports), so the
 * folder is chosen each time. The row says that in words and draws no picker,
 * because a picker with nothing behind it would be a fake control (fix round
 * 2026-09-25; the stored default is a backend follow-up in the w1a report).
 */
function exportFolderRow() {
  return row({
    id: 'da-export-folder',
    label: 'Export folder',
    val: 'Chosen each time',
    help: 'Each export you make asks where to save it, so you pick the folder then. '
      + 'The app keeps no default export folder.',
  });
}

function spreadsheetIdOf(ctx) {
  const cfg = ctx && ctx.sheets && ctx.sheets.config;
  const id = cfg && typeof cfg.spreadsheetId === 'string' ? cfg.spreadsheetId.trim() : '';
  return id || null;
}

/**
 * The Sheets rows other than the credentials row: auto-sync + Sync now.
 * `credentialsRowHtml` is the Google Sheets service row from the Connections &
 * keys view (screens/connections/view.js `renderSheetsServiceRow`), passed in
 * so this file does not import a screen module.
 */
export function sheetsRows(vm, ctx, credentialsRowHtml) {
  const s = _settings(vm);
  const c = ctx || {};
  const hasId = !!spreadsheetIdOf(c);
  const busy = !!(c.settingsBusy && c.settingsBusy.sheetsSync);

  const syncNow = row({
    id: 'da-sheets-sync-now',
    label: 'Sync to Google Sheets now',
    ctl: btn({
      action: 'sheets-sync-now',
      label: busy ? 'Syncing…' : 'Sync now',
      tone: 'ghost',
      disabled: busy || !hasId,
      reason: hasId ? null : 'Set a spreadsheet ID first',
      ariaLabel: 'Sync to Google Sheets now',
    }),
    // 2026-09-25 optimize-16 w1e: says exactly what a sync rewrites (the
    // shared tabs are rebuilt whole for every artist; the Posts tab only for
    // the selected artist). The confirm shows the dry run's row counts first.
    help: hasId
      ? 'Rewrites the shared Audience and Streams tabs for every artist, and the selected artist’s Posts tab, whatever the switch below says.'
      : 'Set up Google Sheets above with a spreadsheet ID first.',
  });

  const autoSyncRow = s
    ? row({
      id: 'da-sheets-autosync',
      label: 'Sync to Google Sheets automatically',
      ctl: tog({
        action: 'sn-toggle-sheets-autosync',
        on: s.sheetsAutoSyncEnabled === true,
        label: 'Sync to Google Sheets automatically',
      }),
      help: s.sheetsAutoSyncEnabled === true
        ? 'On. Each capture updates the spreadsheet.'
        : 'Off. The spreadsheet changes only when you press Sync now.',
    })
    : unreadRow({ id: 'da-sheets-autosync', label: 'Sync to Google Sheets automatically' });

  return `<div class="sn-rowhost">${credentialsRowHtml || ''}</div>` + syncNow + autoSyncRow;
}

/** The export & backups rows (the workspace transfer rows are passed in). */
export function exportPanel(transferRowsHtml) {
  return panel({
    id: 'da-export-panel',
    title: 'Export & backups',
    sub: 'How do you move this workspace, or take a copy of it?',
    scope: SCOPE_MAC,
    body: reportExportRow() + (transferRowsHtml || '') + exportFolderRow(),
    more: EXPORT_CONTENTS,
  });
}

/** Retention — how long run and health logs are kept. */
export function retentionPanel(vm, ctx) {
  const c = ctx || {};
  const discOpen = !!(c.settingsDisc && c.settingsDisc['da-how']);
  return panel({
    id: 'da-retention-panel',
    title: 'Retention',
    sub: 'How long does this Mac keep its run and health logs?',
    scope: SCOPE_MAC,
    body: retentionRow(vm)
      + how({
        id: 'da-how',
        summary: 'Retention is how long captured rows are kept — not whether a missed day can be '
          + 'fetched back.',
        body: rollingWindowRow() + namespaceRecordsRow() + retentionAuthorityRow(),
        open: discOpen,
      }),
  });
}

/** Advanced › Stored rows: the dated census, kept only as dated reference. */
export function renderStoreCensusRows() {
  return localStoreRows()
    + `<div class="sn-census-head">${escapeHtml(`Rows by platform · ${CENSUS_STAMP}`)}</div>`
    + censusBars();
}

/**
 * The Data & backups body without its head: retention, what is on this disk
 * (with backup pruning), and export & backups. Google Sheets is composed by
 * the page (pages/data.js) because its credentials row lives in the
 * Connections view.
 */
export function renderDataSection(vm, ctx) {
  const c = ctx || {};
  return retentionPanel(vm, c)
    + diskPanel(vm)
    + exportPanel(c.transferRowsHtml || '');
}

/* ── the two writes on this section ───────────────────────────────────────── */

/**
 * Both are ROUTE-SCOPED to `settings` and both carry the `sn-` prefix, for the
 * reason `sections/sync.js` records: `settings-*` names are already taken on
 * this route by the live body's handlers, and the Data SCREEN owns its own
 * `settings-set-retention-days`. A flat registration, or a name collision with
 * either, would silently break a working control on another surface.
 */
export const dataSectionActions = {
  // The sa-dd engine's hidden backing control fires `change` with the chosen
  // value (FR-5: that carrier is compliant and is not bypassed).
  'sn-set-retention': async (target, ctx, eventType) => {
    if (eventType !== 'change') return;
    const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
    if (!api || !api.settings || typeof api.settings.patch !== 'function') return;

    const raw = target && target.value != null ? String(target.value) : '';
    // '' is FOREVER and is stored as null — not as 0. `Number('')` is 0, and a
    // retention horizon of zero days would prune everything on the next pass.
    const days = raw === '' ? null : Number(raw);
    if (days !== null && !Number.isFinite(days)) return;

    try {
      await api.settings.patch({ analyticsRetentionDays: days });
    } catch (_e) {
      // The next load re-reads the stored value, so a failed patch leaves the
      // row showing what is actually stored rather than what was clicked.
    }
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  'sn-toggle-sheets-autosync': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
    if (!api || !api.sheets || typeof api.sheets.autoSyncToggle !== 'function') return;

    const chassis = (ctx.settingsChassis && typeof ctx.settingsChassis === 'object')
      ? ctx.settingsChassis
      : null;
    const s = chassis && chassis.settings ? chassis.settings : null;
    if (!s) return;

    try {
      await api.sheets.autoSyncToggle(!(s.sheetsAutoSyncEnabled === true));
    } catch (_e) {
      // Same posture as the select: the reload is the source of truth.
    }
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  /**
   * `sn-open-export` — THE REPORT DOOR (live-QA send-back; retargeted by
   * S9-EXPLORE-REDESIGN.md §2.5b).
   *
   * The one control on this section that leaves the screen. It goes through
   * `navigateTo()`, the app's single navigation choke point, so the retired-
   * route guard, the state-clear block and the history push all apply exactly
   * as they do to a nav click — no second navigation mechanism invented for a
   * button, and no `state.route = 'explore'` written by hand. The action name
   * stays `sn-open-export` (it is route-scoped to `settings`, so the retarget
   * costs nothing — renaming it would only be churn).
   */
  'sn-open-export': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    // S9-EXPLORE-REDESIGN.md §2.5b: the legacy Export workbench is retired —
    // this door now lands on Explore › Report, the Report segment. The
    // segment is seeded BEFORE navigateTo() so it is already in place when
    // Explore's own render reads ctx.exploreSeg.
    ctx.exploreSeg = 'report';
    await navigateTo(ctx, 'explore', {
      rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function'
        ? ctx._rerenderWithLoad()
        : undefined),
    });
  },

  /* ── the storage census controls ───────────────────────────────────────── */

  /**
   * `sn-census-refresh` — recount, on the owner's word.
   *
   * The ONLY thing that re-walks the folder besides opening the section. It is
   * ignored while a walk is already running, so a double-click cannot start two
   * counts racing to publish onto the same cell.
   */
  'sn-census-refresh': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (_disk && _disk.phase === 'loading') return;
    // C1: a prune in flight is already changing the folder this count is
    // about to walk, and its own post-delete recount is queued right behind
    // it. Racing a second walk against that one is exactly the concurrent-
    // walk hazard this guard exists to close — the button is also disabled in
    // this state (diskPanel's `pruneRunning`), but the action itself refuses
    // on principle rather than trusting the UI never to dispatch it anyway.
    if (_prune && _prune.phase === 'running') return;
    // A recount clears the previous prune outcome: that outcome described the
    // disk BEFORE this count, and leaving it beside fresh figures would read as
    // a report on them.
    _prune = null;
    _gen += 1;
    await _runCensus(ctx);
  },

  /**
   * `sn-prune-backups` — the CONFIRM step, and it is a step, not a dialog.
   *
   * The button does not delete. It swaps the row into a two-button confirm
   * (`Delete them` / `Cancel`) in place, so the sentence explaining what will be
   * deleted is on screen at the moment the destructive button is pressed —
   * which a modal that covers the row cannot promise.
   */
  'sn-prune-backups': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _prune = { phase: 'confirm', result: null, error: null };
    _gen += 1;
    _publish(ctx);
    _repaint(ctx);
  },

  'sn-prune-cancel': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    _prune = null;
    _gen += 1;
    _publish(ctx);
    _repaint(ctx);
  },

  /**
   * `sn-prune-confirm` — the one destructive call on this section.
   *
   * It only fires from the confirm state, so a stray dispatch of this action
   * name cannot delete anything the owner was not just asked about. Afterwards
   * the census is re-run, because the panel's figures describe a folder this
   * call just changed.
   */
  'sn-prune-confirm': async (_target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!_prune || _prune.phase !== 'confirm') return;

    // C1: the token is captured BEFORE the first await. `_gen` only moves
    // when some other action (cancel, a fresh recount, re-entering the
    // section) writes to `_prune` on the owner's word — never as a side
    // effect of this handler's own progress — so a mismatch after an await
    // means exactly that: something else spoke for the cell while this
    // delete was in flight, and that action wins.
    const myGen = (_gen += 1);
    _prune = { phase: 'running', result: null, error: null };
    _publish(ctx);
    _repaint(ctx);

    const result = await pruneStorageBackups();

    if (_gen !== myGen) return;

    _prune = result.ok
      ? { phase: 'done', result, error: null }
      : { phase: 'error', result: null, error: result.error };
    _publish(ctx);
    _repaint(ctx);

    // Recount so the backups figure matches the folder as it is now. The
    // outcome row survives this pass deliberately — it is the record of what
    // just happened, and the recount is what makes the numbers beside it true.
    if (result.ok) {
      const outcome = _prune;
      await _runCensus(ctx);
      // Guard the restore itself: `_runCensus` publishes its OWN disk cell
      // unconditionally, which is correct (the walk it ran is real), but
      // restoring `_prune` back to this stale outcome after the walk is only
      // correct if nothing else has claimed the cell in the meantime.
      if (_gen !== myGen) return;
      _prune = outcome;
      _publish(ctx);
      _repaint(ctx);
    }
  },
};

registerRouteActions('settings', dataSectionActions);
