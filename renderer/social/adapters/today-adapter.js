// adapters/today-adapter.js — composes the Today BOARD page's chrome VM.
//
// U-90 (W4, U20-SWAP-RECIPE.md §5 — THE TODAY SWAP): `loadTodayVM` and the
// whole briefing composition it drove (signals · briefing scoreboard · goals ·
// coverage · summary, ~700 lines and every private helper under them) are
// DELETED with the briefing surface itself. Today is the customizable widget
// board now; each widget owns its own `load()` (the FR-7 widget-data seam,
// screens/today/handlers.js's `loadWidgetData`) and reads its own read model,
// so there is no longer ONE composed view-model for the screen. What remains
// here is the PAGE CHROME's VM: the roster, the dataset date, the two
// TENANT facts the header pills state (device integrity, capture advisory),
// and (ONB-12) whether the one-time JSON→SQLite backfill is still running.
//
// Data comes ONLY through existing read models via window.api.* per
// electron/ipc-contract.js. ONB-12 is the one addition to that posture: a
// single synchronous status read (V2.IMPORT_BOOTSTRAP_STATUS) added
// specifically because a read model queried mid-backfill has no way to say
// "not finished loading" instead of "genuinely empty" — see loadBackfillStatus
// below. Missing data is a typed absence, never a coerced zero (Honest
// Instrument, Principle I): see UNGRADED_FINDINGS, loadIntegrity's `gate`
// returns, loadAdvisory's `days: null`, and loadBackfillStatus's
// `running: null`, each of which states WHICH fact is unavailable.
//
// Escaping is the VIEW's job (escapeHtml at render); this adapter returns raw
// strings and never emits HTML.
import { loadWorkspaceVM } from './workspace-adapter.js';
import { loadFindingsVM, errorFindings } from './findings-adapter.js';
import {
  datasetDate, daysBetween, newestDate, observeWorkspaceCaptureDate,
  observeCaptureDateForArtist, scopeDatasetClockToArtist, workspaceDatasetDate,
  claimDatasetClockForPage, datasetDateForArtist,
} from './_shared/dataset-clock.js';

/**
 * The finding-tier gap, as data rather than as prose in three places.
 * `error: []` is NOT "no errors" — `tierGraded:false` is what the rail reads,
 * and it refuses to interpret the empty array as an all-clear.
 *
 * STILL LIVE, AND STILL REACHED (U7, 2026-08-27). D-01 closed and the graded
 * branch below is the normal path now, but this is what an UNREAD roster
 * publishes: no channel on the bridge, a rejecting handler, a store that could
 * not answer. The rail's ungraded branch is the correct rendering of every one
 * of those, so this constant is not dead code — it is the honest state for a
 * board that could not grade, and merging it into "graded with zero errors"
 * would print an all-clear the app never computed.
 */
const UNGRADED_FINDINGS = Object.freeze({
  tierGraded: false,
  passRan: null,
  passFoundNothing: null,
  error: [],
  connections: null,
  missingModel: 'finding-tier / detector-pass read model',
});

/**
 * loadFindings(accountId) → the alarm rail's `vm.findings` contract
 * (screens/today/alarm-rail.js:133-135).
 *
 *   tierGraded  true ONLY when the roster was actually read. The rail's whole
 *               guard turns on this flag, and it must never be true on the
 *               strength of a failed read.
 *   passRan     THE DURABLE FACT (migration 053), not an inference from the
 *               generation. It used to be `vm.generation !== null`, which could
 *               not tell "a pass ran and published nothing" from "no pass has
 *               ever run" — an empty publication inserts no finding row, so
 *               both read as generation:null. The grading pill therefore printed
 *               "no findings pass has run" for an account whose digest, in the
 *               same paint, printed "the pass ran and published no finding".
 *               Now: true when a publication is ON RECORD, false when none is,
 *               `null` only when ungraded — a THIRD value, not a coerced false.
 *   passFoundNothing
 *               true when a pass IS on record AND published an empty roster.
 *               This is the state the two surfaces were disagreeing over, and
 *               it now has a name so neither of them has to infer it. `null`
 *               whenever `passRan` is not a definite true/false.
 *   error       the presented notify-tier findings whose severity is 'error'.
 *               `[]` here is a real, graded "no error-tier finding is open",
 *               which is exactly the claim `tierGraded:true` licenses.
 *   connections stays null: connection health is a different lane
 *               (`connections-adapter`) and this unit does not join it. The rail
 *               already treats null as "no connection clause", not as zero.
 *
 * NEVER THROWS. Any failure falls back to UNGRADED_FINDINGS, which is the state
 * this screen rendered for its whole life before today and is still correct for
 * a board that could not read.
 */
async function loadFindings(accountId) {
  if (!accountId) return UNGRADED_FINDINGS;
  let vm = null;
  try { vm = await loadFindingsVM(accountId); } catch (_) { vm = null; }
  if (!vm || vm.read !== true) return UNGRADED_FINDINGS;
  const errors = errorFindings(vm);
  if (errors === null) return UNGRADED_FINDINGS;
  // 053: read the stored fact, never re-derive it from the generation. A
  // producer that does not send `passRan` (a pre-053 main process, an old
  // fixture) yields null from the findings adapter, and the generation is the
  // only thing left to go on — so that ONE case keeps the old inference, and
  // says here that it is one.
  const passRan = typeof vm.passRan === 'boolean' ? vm.passRan : (vm.generation !== null);
  return {
    tierGraded: true,
    passRan,
    // "Ran and published nothing" — the third state, stated rather than
    // inferred by each surface separately.
    passFoundNothing: passRan === true && Array.isArray(vm.findings)
      ? vm.findings.length === 0
      : null,
    error: errors,
    connections: null,
    missingModel: null,
  };
}

async function loadIntegrity() {
  const api = globalThis.window && globalThis.window.api;
  if (!api || !api.team || typeof api.team.status !== 'function') {
    return { gate: 'team-coordination', devices: null, engine: null };
  }
  let status = null;
  try {
    const res = await api.team.status();
    status = res && res.status ? res.status : res;
  } catch (_) { status = null; }
  if (!status || !status.paired) {
    // NOT "all devices agree". A workspace that has never paired a second
    // device has no second reading to disagree with, and that is a different
    // sentence from agreement.
    return { gate: 'not-paired', devices: null, engine: null };
  }
  let devices = null;
  try {
    if (typeof api.team.adminFleet === 'function') {
      const fleet = await api.team.adminFleet();
      const rows = (fleet && Array.isArray(fleet.devices)) ? fleet.devices : null;
      if (rows) {
        // ── D-02 (Wave 2 read-model audit) — READ THE SHAPE THE PRODUCER SENDS
        // This mapper was written against field names no producer emits.
        // `api.team.adminFleet()` resolves loadFleetHealth(), whose rows are
        // `{ peerId, label, isSelf, lastSeen, firstSeen, schemaVersion,
        // status, revoked, platformCoverage }` (electron/v2/read-models/
        // fleet-health-read-model.js:116-126; ipc-contract.js:770) — there is
        // no `deviceLabel`, no `online`, and no findings hash of any name.
        // Every row therefore fell through to name 'device' and state
        // 'waiting': a real fleet rendered as an anonymous roster of devices
        // that had never reported.
        //
        // The old names are KEPT as fallbacks (after the live ones) so this
        // stays tolerant of any other producer and so existing fixtures that
        // hand-build the old shape keep meaning what they meant.
        devices = rows.map((d) => ({
          name: d.label || d.deviceLabel || d.deviceName || d.peerId || d.deviceId || 'device',
          // A device that has not reported is WAITING, not disagreeing.
          //
          // DEVIATION FROM THE BRIEF, recorded: the brief specified
          // `status === 'online'`, but the producer's own vocabulary is
          // 'ok' | 'degraded' | 'silent' | 'revoked' (mesh-health-read-model
          // .js:53-61, via _statusForPeer) — 'online' is never emitted, so
          // that test would have reproduced the very bug it was fixing.
          // 'ok' is the online state; 'online' is accepted alongside it for
          // any producer that does use the word. Everything else — silent,
          // degraded, revoked, unknown — is NOT online, and this screen's
          // vocabulary has exactly one word for that: waiting.
          state: (d.status === 'ok' || d.status === 'online' || d.online === true) ? 'up' : 'waiting',
          // The findings-hash chip. NO producer computes one today: the fleet
          // row carries liveness and coverage, never a findings hash. So this
          // stays null for every live row, and integrityState() reports
          // `awaiting` — which is the honest answer, and the reason this is a
          // fallback chain rather than an invented value. When a hash producer
          // lands, it slots in here.
          chip: d.findingsChip || d.findingsHash || null,
        }));
      }
    }
  } catch (_) { devices = null; }
  if (!devices) return { gate: 'fleet-unreadable', devices: null, engine: null };
  return { gate: null, devices, engine: status.engineVersion || null };
}

async function loadAdvisory(dsDate) {
  const api = globalThis.window && globalThis.window.api;
  if (!api || !api.activity || typeof api.activity.load !== 'function') return { days: null };
  let raw = null;
  try { raw = await api.activity.load({ limit: 1 }); } catch (_) { raw = null; }
  const runs = (raw && Array.isArray(raw.runs)) ? raw.runs : [];
  const newest = runs.map((r) => r.startedAt || r.finishedAt).filter(Boolean).sort().pop();
  // Without a dataset date there is no anchor to count from, and this screen
  // never reads a wall clock — so the gap is UNKNOWN, which is a real answer
  // and is rendered as one. `0` would claim a session ran today.
  if (!newest || !dsDate) return { days: null, lastSessionAt: newest || null };
  const days = daysBetween(String(newest).slice(0, 10), dsDate);
  return { days: days == null ? null : Math.max(0, days), lastSessionAt: newest };
}

/**
 * loadBackfillStatus() → whether the Stage 2A JSON→SQLite backfill
 * (electron/v2/import/bootstrap-import.js) is running right now (ONB-12).
 *
 * A read model queried while this backfill is mid-flight returns
 * confidently-wrong empty/partial data with no signal attached — this is the
 * one synchronous fact a surface needs to tell "genuinely empty" apart from
 * "not finished loading yet". `running: null` is the THIRD, honest value for
 * an unreadable channel (old preload, rejecting IPC) — never coerced to
 * `false`, which would claim "not running" on the strength of a failed read.
 */
async function loadBackfillStatus() {
  const api = globalThis.window && globalThis.window.api;
  if (!api || !api.v2 || !api.v2.import || typeof api.v2.import.bootstrapStatus !== 'function') {
    return { running: null, startedAt: null, finishedAt: null };
  }
  let raw = null;
  try { raw = await api.v2.import.bootstrapStatus(); } catch (_) { raw = null; }
  if (!raw || typeof raw !== 'object' || typeof raw.running !== 'boolean') {
    return { running: null, startedAt: null, finishedAt: null };
  }
  return {
    running: raw.running,
    startedAt: raw.startedAt || null,
    finishedAt: raw.finishedAt || null,
  };
}

let _seedInFlight = null;

/**
 * seedDatasetClock() — establish the U-08 dataset date BEFORE Today's first
 * paint.
 *
 * WHY THIS EXISTS (A102/A103/A105/A109). The dataset clock is a module
 * singleton seeded lazily by whichever adapter happens to parse a dated payload
 * first (`content-adapter`, `music-adapter`, `connections-adapter`). Today is
 * the boot landing route, so on a cold launch NOTHING has seeded it when
 * `renderTodayBoardPage` runs: the kicker printed "no dataset date in this
 * build", eleven of fourteen widgets stamped `local · not a capture`, the chart
 * reported a self-contradictory window, and the advisory flipped from "unknown"
 * to a gap once a widget's own fire-and-forget lane seeded the clock after the
 * paint. None of that self-corrected, because the board is never re-rendered
 * from the route once the clock seeds.
 *
 * So the ROUTE'S OWN LOAD seeds it, from a real read model, before it reads the
 * date it publishes on the VM.
 *
 * `v2.coverage.load(null, null)` is the source because it is the one channel
 * already in the contract that returns BARE CAPTURE DATES
 * (`accounts[].platforms[].lastSnapshotDate`, 'YYYY-MM-DD') for the whole
 * install. The dataset date is a property of the CAPTURE SET and not of an
 * artist — the clock's own header says so — which is why this read is
 * deliberately unscoped and why it is right for it to be.
 *
 * NOTHING IS INVENTED. The per-artist seed is monotonic and refuses malformed
 * input, an unreachable/rejecting channel seeds nothing, and a store that
 * genuinely holds no capture leaves the clock null — the kicker then keeps
 * saying so and every stamp keeps its typed absence. This adds no IPC channel.
 */
function seedDatasetClock() {
  // 2026-09-25 optimize-16 w0i: single-flight. The app shell primes the clock
  // at boot (primeDatasetClock) while Today's own load seeds it too; sharing
  // the in-flight read keeps that to ONE coverage read, not two.
  if (_seedInFlight) return _seedInFlight;
  _seedInFlight = _seedDatasetClockOnce().finally(() => { _seedInFlight = null; });
  return _seedInFlight;
}

async function _seedDatasetClockOnce() {
  const api = globalThis.window && globalThis.window.api;
  if (!api || !api.v2 || !api.v2.coverage || typeof api.v2.coverage.load !== 'function') return;
  let cov = null;
  try { cov = await api.v2.coverage.load(null, null); } catch (_) { cov = null; }
  const accounts = (cov && Array.isArray(cov.accounts)) ? cov.accounts : [];
  const dates = [];
  for (const acct of accounts) {
    const platforms = (acct && Array.isArray(acct.platforms)) ? acct.platforms : [];
    const acctDates = [];
    for (const p of platforms) if (p && p.lastSnapshotDate) acctDates.push(p.lastSnapshotDate);
    // 2026-09-25 optimize-16 w0-2-freshness (today-health-signals-disagree,
    // data-truth-freshness-dates-disagree) — seed the PER-ARTIST clock from
    // this already-account-grouped payload: Elias Thorne's own newest capture,
    // never Delia Marsh's, however much newer hers is.
    const acctNewest = newestDate(acctDates);
    if (acct && acct.accountId && acctNewest) observeCaptureDateForArtist(String(acct.accountId), acctNewest);
    for (const d of acctDates) dates.push(d);
  }
  // 2026-09-25 r2-freshness: the install-wide newest feeds ONLY the workspace
  // date (the tenant facts below). It used to go through the unkeyed
  // `observeCaptureDate`, which is the date every artist page without a scope
  // reads — that is how Delia's Sep 24 reached Elias's Music page.
  const newest = newestDate(dates);
  if (newest) observeWorkspaceCaptureDate(newest);
}

/**
 * primeDatasetClock(accountId) → the scoped artist's date, or null.
 *
 * 2026-09-25 optimize-16 w0-2-freshness. Seeds the clock (workspace-wide and
 * per artist, from the same unscoped coverage read Today uses) and scopes it to
 * `accountId`, as the SHELL's scope (r2-freshness: page loaders never override
 * it). For the shell to call on boot and on every artist switch, so a page
 * other than Today (Music release detail, catalog cards) never reads a scope
 * left over from a different artist. Adds no IPC channel.
 */
export async function primeDatasetClock(accountId) {
  const id = accountId != null && accountId !== '' ? String(accountId) : null;
  // 2026-09-25 optimize-16 w0i: scope FIRST, synchronously, before the seed's
  // await — so the scope is already this artist's when any page loader runs,
  // and a prime for the previous artist that is still seeding can never
  // re-scope when it lands (the seed below only records per-artist dates).
  scopeDatasetClockToArtist(id, { owner: 'shell' });
  await seedDatasetClock();
  return id !== null ? datasetDateForArtist(id) : datasetDate();
}

/**
 * loadTodayBoardVM(activeArtistId) → the board page's chrome VM.
 *
 * NOT artist-scoped as a whole: the roster is workspace-wide by definition, and
 * the integrity/advisory pair are TENANT facts (W2 — they describe this Mac and
 * this fleet, not the selected artist), so they deliberately do not move when
 * the switcher does.
 *
 * A101 — THE ACTIVE ARTIST COMES FROM THE APPLICATION. `activeArtistId` is the
 * shell's live selection (`state.activeArtistId`, the value the chrome capsule
 * writes). It is honoured whenever it names an artist on the roster; the read
 * model's own `activeArtistId` is the fallback for the first paint of a session
 * before the shell has resolved one. Today used to resolve its workspace from
 * the BOARD's private persisted key alone, so the chrome could say "Delia
 * Marsh" while every widget answered for Elias Thorne.
 */
export async function loadTodayBoardVM(activeArtistId) {
  // 2026-09-25 optimize-16 w0i: claim the clock's page scope as this load
  // STARTS (the artist the shell asked for), and keep the ticket. The scope
  // set after the awaits below carries it, so if the user switched artists
  // while this load was in flight, a newer load owns the scope and this one
  // can no longer take it back.
  const clockTicket = claimDatasetClockForPage(activeArtistId != null ? String(activeArtistId) : null);
  const ws = await loadWorkspaceVM().catch(() => null);
  const artists = (ws && Array.isArray(ws.artists)) ? ws.artists : [];
  // Resolved BEFORE the dataset date is read (moved up 2026-09-25 optimize-16
  // w0-2-freshness): the per-artist date below needs to know WHICH artist it
  // is reading for, and this resolution depends only on `ws`/`activeArtistId`
  // — never on the clock — so hoisting it changes no other behaviour.
  const wanted = activeArtistId != null ? String(activeArtistId) : null;
  const onRoster = wanted && artists.some((a) => String(a.id) === wanted);
  const active = onRoster
    ? wanted
    : (ws && ws.activeArtistId ? String(ws.activeArtistId) : null);
  const activeArtist = artists.filter((a) => String(a.id) === active)[0] || artists[0] || null;
  // Seeded BEFORE any dataset date is read, and awaited, so the value published
  // on the VM and the value every widget stamp reads are the same value.
  await seedDatasetClock();
  // 2026-09-25 optimize-16 w0-2-freshness (today-health-signals-disagree,
  // data-truth-freshness-dates-disagree). The whole dataset clock is scoped to
  // THIS artist before anything reads it, so the kicker, every widget's
  // "as of" stamp (`def.stamp` = `() => datasetDate()`), the silent-day and
  // countdown counts, the chart window end and the findings adapter all read
  // the same per-artist date: Elias Thorne's pages read his own newest capture
  // (2026-09-21 on the clone DB), never Delia Marsh's (2026-09-24). No
  // fallback to another artist's date — an artist with no capture reads null.
  // With no artist to scope to (empty roster), the scope is cleared and the
  // clock reads workspace-wide, as before.
  //
  // r2-freshness: Today owns this scope as a PAGE ('page'), so the next page
  // loader that reads another artist's payload releases it (dataset-clock.js
  // state note) — Elias's scope never follows the user onto Delia's Music. A
  // scope the shell set for the same artist stays the shell's. The kicker
  // reads the KEYED date, so it is this artist's own date even if a shell
  // scope were somehow elsewhere.
  scopeDatasetClockToArtist(activeArtist ? String(activeArtist.id) : null, { owner: 'page', ticket: clockTicket });
  // With NO artist on the roster there is no artist page and so no other
  // artist whose date could leak: the kicker then states the install's newest
  // capture, exactly as it always did.
  const dsForArtist = activeArtist ? datasetDate(String(activeArtist.id)) : workspaceDatasetDate();
  // `ds` — the WORKSPACE-WIDE date — stays for the two TENANT facts below
  // (`loadAdvisory`, `workspaceEmpty`), which describe this install, not one
  // artist, exactly as they always have.
  const ds = workspaceDatasetDate();
  const [integrity, advisory, backfill] = await Promise.all([
    loadIntegrity(),
    loadAdvisory(ds),
    loadBackfillStatus(),
  ]);
  // AFTER the artist is resolved, and deliberately so: a finding roster belongs
  // to exactly ONE account (migration 051) and there is no device-wide read, so
  // this cannot be hoisted into the Promise.all above beside the two TENANT
  // facts. A board with no artist has no roster to grade, and `loadFindings`
  // returns the ungraded state for that rather than reading for nobody.
  const findings = await loadFindings(activeArtist ? String(activeArtist.id) : null);
  return {
    artists,
    // The id and the NAME are resolved from the same artist row. The board keys
    // its layout off this id and the kicker prints this name, so publishing an
    // id that resolved to nothing while the kicker fell back to `artists[0]`
    // would reintroduce A101's mismatch through the back door.
    activeArtistId: activeArtist ? String(activeArtist.id) : null,
    workspaceName: activeArtist ? activeArtist.name : null,
    datasetDate: dsForArtist || null,
    findings,
    integrity,
    advisory,
    // ONB-12: true while the one-time JSON→SQLite backfill is still running.
    // Consumers that would otherwise render a confidently-wrong empty state
    // during it should show the honest in-progress state instead — this
    // adapter only carries the fact; it does not decide how any widget
    // presents it.
    backfill,
    // D4 (teammate first-run card) — "nothing at all", a STRONGER and
    // DIFFERENT signal than startHereStripHTML's "fewer than half the placed
    // widgets read live" threshold (view.js's own note on that function). This
    // is true only when BOTH:
    //   no accounts   every artist on the roster has zero connected platform
    //                 accounts (or there is no artist at all) — `platformCount`
    //                 comes straight off workspace-adapter.js's own mapped row,
    //                 not re-derived from anything this adapter reads itself.
    //   no imported/
    //   captured data `ds` (the dataset clock) is null — seedDatasetClock()
    //                 above observed it from `v2.coverage.load(null, null)`,
    //                 which is UNSCOPED across every artist/account/platform in
    //                 the install and carries a snapshot date regardless of
    //                 whether that snapshot arrived by scrape or by CSV import
    //                 (both write through the same snapshot store). A null
    //                 dataset date is therefore "this install has never
    //                 recorded a single snapshot of any kind", not merely "the
    //                 active artist is thin".
    // Never true before the workspace VM itself has loaded (the `artists`
    // fallback above is `[]` on a read failure, which must not read as "empty
    // on purpose").
    workspaceEmpty: !!ws
      && (artists.length === 0 || artists.every((a) => !a || Number(a.platformCount) === 0))
      && !ds,
  };
}
